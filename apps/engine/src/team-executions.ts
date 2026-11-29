import {
  ACTIVE_TEAM_EXECUTION_STATUSES,
  ApproveTeamPlanSchema,
  DEFAULT_TEAM_PREFERENCES,
  NOTIFICATION_MESSAGE_MAX,
  NOTIFICATION_TITLE_MAX,
  STAGE_STATUS_OF_EXECUTION,
  TeamContinueActionSchema,
  TeamPreferencesSchema,
  TeamStageIndexSchema,
  TEAM_ROLE_CONTEXT,
  TEAM_ROLE_LABELS,
  TEAM_SUMMARY_FILES_MAX,
  currentWaveStages,
  parseInput,
  teamWaves,
  type AiProvider,
  type ApproveTeamPlanInput,
  type BackgroundJob,
  type ContextTarget,
  type ContextTask,
  type TaskAssessment,
  type CreateJobInput,
  type CreateNotificationInput,
  type ExecuteTaskInput,
  type LlmWrapperStatus,
  type PreflightPlan,
  type PreflightWorkspace,
  type PreflightWorkspaceDetails,
  type TaskExecution,
  type TeamContinueAction,
  type TeamExecution,
  type TeamPauseReason,
  type TeamPreferences,
  type TeamPreflightOption,
  type TeamProfileOption,
  type TeamProposal,
  type TeamStage,
  type TeamStageAttention,
  type TeamStageStatus,
  type UsageOverview,
} from '@atlas/contracts';
import {
  assessTask,
  briefFiles,
  proposeStages,
  stageObjective,
  teamRisks,
  waveOverlaps,
  type ResolvedTarget,
  type SharedContextService,
  type TeamExecutionStore,
} from '@atlas/context';
import { AtlasError, describeError, type Logger } from '@atlas/shared';
import type { TaskExecutionStartOptions } from './task-executions.js';

const PROVIDER_NAMES: Record<AiProvider, string> = { claude: 'Claude Code', codex: 'Codex' };
export const TEAM_HISTORY_LIMIT = 10;

const PAUSE_MESSAGES: Record<TeamPauseReason, string> = {
  'manual-advance': 'is ready for its next member',
  'stage-failed': 'stopped: a member failed',
  'stage-untracked': 'cannot tell whether a member finished',
  'stage-interrupted': 'stopped: a member was interrupted',
  'launch-failed': 'could not start a member',
  'engine-restart': 'stopped when ATLAS quit',
};

/** Where the attention preference is stored (SDD-028 Q3). */
export const TEAM_PREFERENCES_KEY = 'team.preferences';
/** How often members are checked for attention (SDD-028). */
export const TEAM_ATTENTION_INTERVAL_MS = 30_000;
/** Opening a member again within this time is not saved again (SDD-028). */
const SEEN_THROTTLE_MS = 60_000;
const MINUTE_MS = 60_000;

/** Ended without success: the user retries, skips or takes it as finished. */
const UNSUCCESSFUL: readonly TeamStageStatus[] = [
  'FAILED',
  'UNTRACKED',
  'INTERRUPTED',
  'CANCELLED',
];
/** Ended members a user may still need to look at (SDD-028 `unseen`). */
const ENDED: readonly TeamStageStatus[] = ['SUCCEEDED', 'FAILED', 'UNTRACKED', 'INTERRUPTED'];

/** Done for the wave: succeeded, skipped, or taken as finished by the user. */
const isDone = (stage: TeamStage) =>
  stage.status === 'SUCCEEDED' || stage.status === 'SKIPPED' || (stage.acceptedAt ?? null) !== null;

const latestTime = (...values: (string | Date | null | undefined)[]): number =>
  Math.max(
    ...values.map((value) =>
      value == null ? Number.NEGATIVE_INFINITY : new Date(value).getTime(),
    ),
  );

const truncate = (value: string, max: number) =>
  value.length <= max ? value : `${value.slice(0, max - 1)}…`;

/** The parts of the Task Execution Hub a team uses (SDD-025 Task 02). */
export interface TeamTaskRuns {
  execute(input: ExecuteTaskInput, options: TaskExecutionStartOptions): Promise<TaskExecution>;
  cancel(target: ContextTarget, id: string): Promise<TaskExecution>;
  review(target: ContextTarget, id: string): Promise<TaskExecution>;
  activeForTask(taskId: string): Promise<TaskExecution | null>;
}

export interface TeamPreflight {
  openProject(projectId: string): Promise<PreflightWorkspace>;
  workspace(id: string): Promise<PreflightWorkspaceDetails>;
  plan(input: unknown): Promise<PreflightPlan>;
}

export interface TeamExecutionServiceDependencies {
  store: TeamExecutionStore;
  context: SharedContextService;
  resolveContextTarget: (target: ContextTarget) => Promise<ResolvedTarget>;
  runs: TeamTaskRuns;
  wrapperStatus: (target: ResolvedTarget) => Promise<Record<AiProvider, LlmWrapperStatus>>;
  usage: () => Promise<UsageOverview>;
  preflight: TeamPreflight;
  jobs: {
    create(input: CreateJobInput): Promise<BackgroundJob>;
    cancel(id: string): Promise<unknown>;
  };
  /** Terminal groups: a team's members open side by side in one (PLAN-056 Q3). */
  terminalGroups: {
    /** Null when no group can be created (e.g. the limit was reached). */
    create(name: string): Promise<string | null>;
    exists(id: string): Promise<boolean>;
  };
  /** Registered worktrees of the project (PLAN-067). */
  worktrees: {
    /** The folder the team works in; throws unless the worktree is active and listed. */
    workingDirectory(worktreeId: string, projectId: string): Promise<string>;
    branch(worktreeId: string): Promise<string | null>;
  };
  /** What the terminals of members show (SDD-028 attention); in memory in the Engine. */
  terminals: {
    /** When the terminal last printed output; null when unknown. */
    lastOutputAt(terminalId: string): Date | null;
    /** When the user last marked the terminal reviewed; null when never. */
    reviewedAt(terminalId: string): Date | null;
  };
  /** Application settings, for the attention preference. */
  settings: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
  };
  publishNotification: (input: CreateNotificationInput) => Promise<void>;
  onChange: (execution: TeamExecution) => void;
  generateId: () => string;
  now: () => Date;
  logger: Logger;
}

const targetOf = (execution: TeamExecution): ContextTarget =>
  execution.projectId !== null
    ? { projectId: execution.projectId }
    : { workspacePath: execution.workspacePath! };

const isActive = (execution: TeamExecution) =>
  ACTIVE_TEAM_EXECUTION_STATUSES.includes(execution.status);

/**
 * "Execute with ATLAS" (SDD-026 Task 02). ATLAS has no multi-agent orchestration engine
 * yet (SDD-005 Milestone B), so an approved team runs as a sequence of waves of ordinary
 * task executions, one member per stage in its own terminal, through the Task Execution Hub.
 * Members of one wave run at the same time; the next wave starts when every member of the
 * current one succeeded or was skipped (SDD-028). Stages without a wave run alone, so teams
 * approved before 0.57.0 run one member at a time as before.
 * Nothing runs before approval; nothing is retried, skipped or added without the user;
 * the task is never completed: a finished team asks for review.
 */
export class TeamExecutionService {
  /** One change at a time: approvals, run events and user actions never interleave. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Task executions started as team stages: their own notifications are not sent. */
  private readonly stageRuns = new Set<string>();

  constructor(private readonly deps: TeamExecutionServiceDependencies) {}

  /** Whether a task execution is a stage of a team (its outcome is reported by the team). */
  isStage(executionId: string): boolean {
    return this.stageRuns.has(executionId);
  }

  // Proposal (Milestone A) ----------------------------------------------------

  async proposal(rawTarget: ContextTarget, taskId: string): Promise<TeamProposal> {
    const target = await this.deps.resolveContextTarget(rawTarget);
    const task = await this.deps.context.getTask(target, taskId);
    const [assessment, wrappers, profiles, preflight] = await Promise.all([
      this.assess(target, task),
      this.deps.wrapperStatus(target),
      this.profiles(),
      this.preflightOption(target),
    ]);
    const providers = (['claude', 'codex'] as const).map((provider) => ({
      provider,
      availability: wrappers[provider],
    }));
    const stages = proposeStages(assessment, providers, profiles);
    return {
      taskId: task.id,
      assessment,
      stages,
      risks: teamRisks(assessment, stages, providers),
      providers,
      profiles,
      preflight,
      estimate: null,
    };
  }

  list(rawTarget: ContextTarget, taskId: string): Promise<TeamExecution[]> {
    return this.deps.resolveContextTarget(rawTarget).then(async (target) => {
      await this.deps.context.getTask(target, taskId);
      return this.deps.store.listForTask(taskId, TEAM_HISTORY_LIMIT);
    });
  }

  // Approval (FR-005, FR-006) -------------------------------------------------

  approve(raw: ApproveTeamPlanInput): Promise<TeamExecution> {
    return this.exclusive(async () => {
      const request = parseInput(ApproveTeamPlanSchema, raw);
      const target = await this.deps.resolveContextTarget(request.target);
      const task = await this.deps.context.getTask(target, request.taskId);
      const repeated = await this.deps.store.findByRequestId(request.requestId);
      if (repeated !== null) {
        if (repeated.taskId !== task.id) {
          throw invalid('requestId', 'This request was already used for another task.');
        }
        return repeated;
      }
      if (task.status !== 'open') {
        throw invalid('taskId', 'Only open tasks can be executed. Reopen the task first.');
      }
      const activeTeams = await this.deps.store.listActive();
      const active = activeTeams.some((item) => item.taskId === task.id);
      if (active || (await this.deps.runs.activeForTask(task.id)) !== null) {
        throw new AtlasError('TEAM_EXECUTION_ACTIVE');
      }
      // Teams work side by side only in worktrees (PLAN-067 Q4): two teams in the same
      // project folder would change the same files.
      let worktree: TeamExecution['worktree'] = null;
      if (request.worktreeId !== undefined) {
        if (target.owner.projectId === null) {
          throw invalid('worktreeId', 'Worktrees belong to registered projects.');
        }
        worktree = {
          id: request.worktreeId,
          path: await this.deps.worktrees.workingDirectory(
            request.worktreeId,
            target.owner.projectId,
          ),
          branch: (await this.deps.worktrees.branch(request.worktreeId)) ?? '',
        };
      } else if (
        activeTeams.some(
          (item) =>
            (item.worktree ?? null) === null &&
            item.projectId === target.owner.projectId &&
            item.workspacePath === target.owner.workspacePath,
        )
      ) {
        throw invalid(
          'worktreeId',
          'Another team works in the project folder. Run this team in a worktree, or wait for it to finish.',
        );
      }
      const wrappers = await this.deps.wrapperStatus(target);
      const profiles = (await this.deps.usage()).profiles.map((report) => report.profile);
      const stages: TeamStage[] = request.stages.map((stage, index) => {
        if (wrappers[stage.provider] === 'missing') {
          throw invalid(
            `stages.${index}.provider`,
            `${PROVIDER_NAMES[stage.provider]} is not installed. Choose another provider.`,
          );
        }
        const profile =
          stage.profileId === undefined
            ? null
            : (profiles.find(
                (item) =>
                  item.id === stage.profileId && item.providerId === stage.provider && !item.hidden,
              ) ?? null);
        if (stage.profileId !== undefined && profile === null) {
          throw invalid(`stages.${index}.profileId`, 'Choose an account profile of this provider.');
        }
        return {
          role: stage.role,
          provider: stage.provider,
          profileId: profile?.id ?? null,
          profileName: profile?.displayName ?? null,
          // An AI Team leader's assignment (PLAN-066); the role's generic one otherwise.
          brief: stage.brief ?? null,
          status: 'PENDING',
          executionIds: [],
          sessionIds: [],
          terminalId: null,
          exitCode: null,
          startedAt: null,
          endedAt: null,
          changedFiles: [],
          commits: [],
          wave: stage.wave ?? null,
        };
      });
      // Checked again here: a hand-edited preview cannot put overlapping members together.
      const overlap = waveOverlaps(
        stages.map((stage) => ({ wave: stage.wave, files: briefFiles(stage.brief) })),
      )[0];
      if (overlap !== undefined) {
        const [a, b] = overlap;
        throw invalid(
          'stages',
          `${TEAM_ROLE_LABELS[stages[a]!.role]} and ${TEAM_ROLE_LABELS[stages[b]!.role]} name the same files. Put them in different waves.`,
        );
      }
      if (request.preflight !== null) await this.checkPreflight(target, request.preflight);
      const assessment = await this.assess(target, task);
      const terminalGroupId = await this.deps.terminalGroups
        .create(truncate(`ATLAS · ${task.title}`, 60))
        .catch(() => null);
      const execution: TeamExecution = {
        id: this.deps.generateId(),
        requestId: request.requestId,
        taskId: task.id,
        ...target.owner,
        status: 'RUNNING',
        pause: null,
        pauseDetail: null,
        advance: request.advance,
        terminalGroupId,
        worktree,
        stages,
        currentStage: 0,
        runningStages: [],
        complexity: assessment.complexity,
        preflight:
          request.preflight === null
            ? null
            : { ...request.preflight, jobId: null, result: 'not-requested' },
        summary: null,
        approvedAt: this.timestamp(),
        finishedAt: null,
        reviewedAt: null,
      };
      await this.deps.store.insert(execution);
      this.deps.logger.info('Team execution approved', {
        teamExecutionId: execution.id,
        taskId: task.id,
        stages: stages.map((stage) => stage.role),
        waves: teamWaves(stages).length,
      });
      return this.launchWave(execution, teamWaves(stages)[0]!);
    });
  }

  // User decisions (FR-011, FR-013) --------------------------------------------

  /**
   * The user's decision. Without a stage index it applies to the whole paused team, as
   * before waves; with one, to that member of the current wave, also while the team runs
   * (SDD-028).
   */
  continue(
    rawTarget: ContextTarget,
    id: string,
    rawAction: unknown,
    rawStageIndex?: unknown,
  ): Promise<TeamExecution> {
    return this.exclusive(async () => {
      const action: TeamContinueAction = parseInput(TeamContinueActionSchema, rawAction);
      const stageIndex =
        rawStageIndex === undefined ? undefined : parseInput(TeamStageIndexSchema, rawStageIndex);
      const execution = await this.owned(rawTarget, id);
      if (stageIndex !== undefined) return this.continueStage(execution, action, stageIndex);
      if (execution.status !== 'PAUSED') throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
      const wave = currentWaveStages(execution);
      // Paused after the last member: only the Preflight step is left.
      if (wave.length === 0) {
        if (action === 'retry' && execution.preflight !== null) return this.runPreflight(execution);
        return this.complete({
          ...execution,
          preflight: execution.preflight && { ...execution.preflight, result: 'not-run' },
        });
      }
      const stageAt = (index: number) => execution.stages[index]!;
      const unsuccessful = wave.filter(
        (index) => UNSUCCESSFUL.includes(stageAt(index).status) && !isDone(stageAt(index)),
      );
      const pending = wave.filter((index) => stageAt(index).status === 'PENDING');
      switch (action) {
        case 'retry': {
          const index = unsuccessful[0];
          if (index === undefined) throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
          return this.decide(await this.startStage(this.resumed(execution), index));
        }
        case 'skip': {
          const index = [...unsuccessful, ...pending].sort((a, b) => a - b)[0];
          if (index === undefined) throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
          return this.decide(
            this.withStage(execution, index, { status: 'SKIPPED', attention: null }),
          );
        }
        case 'next': {
          // Waiting members start; ended ones (e.g. untracked) are taken as finished.
          if (pending.length > 0) return this.launchWave(execution, wave, pending);
          const accepted = unsuccessful.reduce(
            (current, index) =>
              this.withStage(current, index, { acceptedAt: this.timestamp(), attention: null }),
            execution,
          );
          return this.decide(accepted);
        }
      }
    });
  }

  /** An action on one member of the current wave (SDD-028). */
  private async continueStage(
    execution: TeamExecution,
    action: TeamContinueAction,
    index: number,
  ): Promise<TeamExecution> {
    if (execution.status !== 'RUNNING' && execution.status !== 'PAUSED') {
      throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
    }
    // The index comes from the renderer: only a member of the current wave can be addressed.
    if (!currentWaveStages(execution).includes(index) || index >= execution.stages.length) {
      throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
    }
    const stage = execution.stages[index]!;
    switch (action) {
      case 'retry':
        if (!UNSUCCESSFUL.includes(stage.status)) {
          throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
        }
        return this.decide(await this.startStage(this.resumed(execution), index));
      case 'skip':
        if (stage.status === 'SUCCEEDED' || stage.status === 'SKIPPED') {
          throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
        }
        // A running member is stopped first (Ctrl+C); its end is then ignored.
        if (stage.status === 'RUNNING') await this.stopRun(execution, stage);
        this.deps.logger.info('Team stage skipped', {
          teamExecutionId: execution.id,
          stage: index,
          role: stage.role,
          wasRunning: stage.status === 'RUNNING',
        });
        return this.decide(
          this.withStage(execution, index, { status: 'SKIPPED', attention: null }),
        );
      case 'next':
        if (stage.status === 'PENDING') {
          return this.decide(await this.startStage(this.resumed(execution), index));
        }
        if (!UNSUCCESSFUL.includes(stage.status) || isDone(stage)) {
          throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
        }
        return this.decide(
          this.withStage(execution, index, { acceptedAt: this.timestamp(), attention: null }),
        );
    }
  }

  cancel(rawTarget: ContextTarget, id: string): Promise<TeamExecution> {
    return this.exclusive(async () => {
      const execution = await this.owned(rawTarget, id);
      if (!isActive(execution)) throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
      // Every running member of the wave is stopped (SDD-028).
      for (const stage of execution.stages) {
        if (stage.status === 'RUNNING') await this.stopRun(execution, stage);
      }
      if (execution.status === 'CHECKING' && execution.preflight?.jobId) {
        await this.deps.jobs.cancel(execution.preflight.jobId).catch(() => undefined);
      }
      return this.save({
        ...execution,
        status: 'CANCELLED',
        pause: null,
        pauseDetail: null,
        stages: execution.stages.map((stage) => ({
          ...stage,
          status: stage.status === 'PENDING' ? 'CANCELLED' : stage.status,
          attention: null,
        })),
        preflight: execution.preflight && {
          ...execution.preflight,
          result: execution.preflight.result === 'running' ? 'not-run' : execution.preflight.result,
        },
        finishedAt: this.timestamp(),
      });
    });
  }

  // Agents console (SDD-028) ----------------------------------------------------

  /** Active team executions of every project and workspace, oldest first (desktop only). */
  active(): Promise<TeamExecution[]> {
    return this.deps.store.listActive();
  }

  /** The user opened a member: its "unseen" attention ends and "quiet" starts over. */
  markSeen(rawTarget: ContextTarget, id: string, rawStageIndex: unknown): Promise<TeamExecution> {
    return this.exclusive(async () => {
      const index = parseInput(TeamStageIndexSchema, rawStageIndex);
      const execution = await this.owned(rawTarget, id);
      const stage = execution.stages[index];
      if (stage === undefined) throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
      const now = this.deps.now();
      if (
        (stage.attention ?? null) === null &&
        now.getTime() - latestTime(stage.seenAt) < SEEN_THROTTLE_MS
      ) {
        return execution;
      }
      return this.save(
        this.withStage(execution, index, { seenAt: now.toISOString(), attention: null }),
      );
    });
  }

  /** When a member asks for attention; the default when unset or unreadable (SDD-028 Q3). */
  async preferences(): Promise<TeamPreferences> {
    try {
      const text = await this.deps.settings.get(TEAM_PREFERENCES_KEY);
      if (text == null) return DEFAULT_TEAM_PREFERENCES;
      const parsed = TeamPreferencesSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : DEFAULT_TEAM_PREFERENCES;
    } catch {
      return DEFAULT_TEAM_PREFERENCES;
    }
  }

  async setPreferences(input: unknown): Promise<TeamPreferences> {
    const preferences = parseInput(TeamPreferencesSchema, input);
    await this.deps.settings.set(TEAM_PREFERENCES_KEY, JSON.stringify(preferences));
    this.deps.logger.info('Team preferences changed', preferences);
    return preferences;
  }

  /**
   * Flags members of current waves that need the user (SDD-028): running and quiet for N
   * minutes, or ended and not opened or reviewed for N minutes. One notification per
   * attention episode, only while the team runs: a paused team already asked for a decision.
   * Saves only executions whose attention changed.
   */
  checkAttention(): Promise<void> {
    return this.exclusive(async () => {
      const { attentionMinutes } = await this.preferences();
      const thresholdMs = attentionMinutes * MINUTE_MS;
      for (const execution of await this.deps.store.listActive()) {
        await this.refreshAttention(execution, thresholdMs, attentionMinutes);
      }
    });
  }

  /** Explicit review of the outcome (FR-012); the members' runs are reviewed with it. */
  review(rawTarget: ContextTarget, id: string): Promise<TeamExecution> {
    return this.exclusive(async () => {
      const execution = await this.owned(rawTarget, id);
      if (isActive(execution)) throw new AtlasError('TEAM_EXECUTION_INVALID_STATE');
      if (execution.reviewedAt !== null) return execution;
      for (const runId of execution.stages.flatMap((stage) => stage.executionIds)) {
        await this.deps.runs.review(targetOf(execution), runId).catch(() => undefined);
      }
      return this.save({ ...execution, reviewedAt: this.timestamp() });
    });
  }

  // Run events ----------------------------------------------------------------

  /** A stage's task execution changed: untracked runs can never report their end. */
  stageChanged(run: TaskExecution): Promise<void> {
    if (run.status !== 'UNTRACKED' || !this.stageRuns.has(run.id)) return Promise.resolve();
    return this.exclusive(async () => {
      const found = await this.findStage(run);
      if (found === null || !this.isLatestRun(found, run.id)) return;
      const updated = this.withStage(found.execution, found.index, {
        status: 'UNTRACKED',
        exitCode: null,
      });
      if (updated.status === 'CANCELLED') {
        await this.save(updated);
        return;
      }
      // Siblings may still run: the wave decides once every member ended (SDD-028).
      await this.decide(updated);
    });
  }

  /** A stage's task execution reached a final status (the tracker's settle hook). */
  stageSettled(run: TaskExecution): Promise<void> {
    return this.exclusive(async () => {
      const found = await this.findStage(run);
      if (found === null || !this.isLatestRun(found, run.id)) return;
      const { index } = found;
      const status = STAGE_STATUS_OF_EXECUTION[run.status] ?? 'FAILED';
      const evidence = await this.evidence(found.execution, run.aiSessionId);
      const execution = this.withStage(found.execution, index, {
        status,
        exitCode: run.exitCode,
        endedAt: run.endedAt,
        attention: null,
        ...evidence,
      });
      if (execution.status === 'CANCELLED') {
        await this.save(execution);
        return;
      }
      await this.decide(execution);
    });
  }

  /** The Preflight job of a team ended. */
  preflightFinished(job: BackgroundJob): Promise<void> {
    return this.exclusive(async () => {
      const execution = (await this.deps.store.listActive()).find(
        (item) => item.status === 'CHECKING' && item.preflight?.jobId === job.id,
      );
      if (execution === undefined || execution.preflight === null) return;
      await this.complete({
        ...execution,
        preflight: {
          ...execution.preflight,
          result:
            job.status === 'COMPLETED' ? 'passed' : job.status === 'FAILED' ? 'failed' : 'not-run',
        },
      });
    });
  }

  /**
   * After a restart nothing of a team can still run (its stages were interrupted with
   * their terminals): active teams wait for the user. Nothing is rerun automatically, and
   * no attention notification is sent for them.
   */
  recover(): Promise<void> {
    return this.exclusive(async () => {
      for (const execution of await this.deps.store.listActive()) {
        for (const runId of execution.stages.flatMap((stage) => stage.executionIds)) {
          this.stageRuns.add(runId);
        }
        if (execution.status === 'PAUSED') continue;
        // Every running member of the wave was interrupted (SDD-028).
        const paused: TeamExecution = {
          ...execution,
          stages: execution.stages.map((stage) =>
            stage.status === 'RUNNING'
              ? { ...stage, status: 'INTERRUPTED' as const, attention: null }
              : stage,
          ),
          preflight: execution.preflight && {
            ...execution.preflight,
            result:
              execution.preflight.result === 'running'
                ? ('not-run' as const)
                : execution.preflight.result,
          },
        };
        await this.pause(paused, 'engine-restart', null, { notify: false });
      }
    });
  }

  // Internals -----------------------------------------------------------------

  /** Task text, the files its context refers to, and the decisions it must respect. */
  private async assess(target: ResolvedTarget, task: ContextTask): Promise<TaskAssessment> {
    const [entries, decisions] = await Promise.all([
      this.deps.context.list(target, { taskId: task.id }),
      this.deps.context.listDecisions(target),
    ]);
    return assessTask({
      task,
      contextFiles: [
        ...new Set(entries.flatMap((entry) => entry.refs.files.map((ref) => ref.path))),
      ],
      decisions: decisions.filter(
        (decision) => decision.taskId === null || decision.taskId === task.id,
      ),
    });
  }

  /**
   * Starts the members of a wave (all of it, or `only` those still waiting) one after
   * another, inside the exclusive queue: each launch creates a task execution and a
   * terminal (SDD-028). A member that cannot start does not keep the others from starting.
   */
  private async launchWave(
    execution: TeamExecution,
    wave: number[],
    only: number[] = wave,
  ): Promise<TeamExecution> {
    let current: TeamExecution = {
      ...this.resumed(execution),
      runningStages: wave,
      currentStage: wave[0]!,
    };
    for (const index of only) {
      // Saved after each launch: a run that ends at once finds its stage.
      current = await this.save(await this.startStage(current, index));
    }
    return this.decide(current);
  }

  /**
   * Starts one member in a new terminal through the Task Execution Hub (FR-007, FR-008). Not
   * saved: the caller decides the wave. A launch failure marks the stage FAILED with a safe
   * detail.
   */
  private async startStage(execution: TeamExecution, index: number): Promise<TeamExecution> {
    const stage = execution.stages[index]!;
    try {
      const target = await this.workTarget(execution);
      const task = await this.deps.context.getTask(target, execution.taskId);
      // The user may have removed the group: the member then opens like any terminal.
      const groupId =
        execution.terminalGroupId !== null &&
        (await this.deps.terminalGroups.exists(execution.terminalGroupId).catch(() => false))
          ? execution.terminalGroupId
          : undefined;
      const wave = currentWaveStages(execution);
      const first = Math.min(...wave, index);
      const teamRunIds = new Set(execution.stages.flatMap((item) => item.executionIds));
      const run = await this.deps.runs.execute(
        {
          requestId: this.deps.generateId(),
          target: targetOf(execution),
          taskId: task.id,
          provider: stage.provider,
          ...(stage.profileId === null ? {} : { profileId: stage.profileId }),
          mode: 'new-terminal',
          objective: stageObjective({
            task,
            stages: execution.stages,
            index,
            // Only earlier waves hand off; members of this wave work alongside (SDD-028).
            previous: execution.stages.slice(0, first).filter((item) => item.status !== 'PENDING'),
            alongside: wave
              .filter((other) => other !== index)
              .map((other) => ({
                role: execution.stages[other]!.role,
                files: briefFiles(execution.stages[other]!.brief),
              })),
          }),
          agentRole: TEAM_ROLE_CONTEXT[stage.role],
        },
        {
          ...(groupId === undefined ? {} : { groupId }),
          ...(execution.worktree ? { directory: execution.worktree.path } : {}),
          // Members of this team run the same task side by side (SDD-028); any other active
          // run of the task (e.g. started by hand while the team was paused) still blocks.
          allowActive: (active) => teamRunIds.has(active.id),
        },
      );
      this.stageRuns.add(run.id);
      this.deps.logger.info('Team stage started', {
        teamExecutionId: execution.id,
        stage: index,
        role: stage.role,
        wave: stage.wave ?? null,
        executionId: run.id,
      });
      return this.withStage(execution, index, {
        status: run.status === 'UNTRACKED' ? 'UNTRACKED' : 'RUNNING',
        executionIds: [...stage.executionIds, run.id],
        sessionIds: [...stage.sessionIds, run.aiSessionId],
        terminalId: run.terminalId,
        exitCode: null,
        startedAt: run.createdAt,
        endedAt: null,
        launchError: null,
        acceptedAt: null,
        attention: null,
      });
    } catch (error) {
      this.deps.logger.warn('Team stage could not start', {
        teamExecutionId: execution.id,
        stage: index,
        role: stage.role,
        error: describeError(error),
      });
      return this.withStage(execution, index, {
        status: 'FAILED',
        launchError:
          error instanceof AtlasError ? error.userMessage : 'The member could not start.',
        acceptedAt: null,
        attention: null,
      });
    }
  }

  /**
   * The wave decision (SDD-028), run after every change of a member: while a member runs
   * the team keeps running; once none does, the next wave starts when every member is done,
   * and the team pauses once otherwise (Q1).
   */
  private async decide(execution: TeamExecution): Promise<TeamExecution> {
    const wave = currentWaveStages(execution);
    // No current wave: nothing to decide (never restart the team from its first wave).
    if (wave.length === 0) return this.save(execution);
    const stages = wave.map((index) => ({ index, stage: execution.stages[index]! }));
    if (stages.some(({ stage }) => stage.status === 'RUNNING')) {
      return this.save({ ...execution, status: 'RUNNING', pause: null, pauseDetail: null });
    }
    const blocking = stages.filter(({ stage }) => !isDone(stage));
    if (blocking.length === 0) return this.advance(execution, wave);
    const failed = blocking.find(({ stage }) => stage.status !== 'PENDING');
    if (failed === undefined) {
      // Only waiting members are left (manual advance): nothing changed for the user.
      if (execution.status === 'PAUSED' && execution.pause === 'manual-advance') {
        return this.save(execution);
      }
      return this.pause(execution, 'manual-advance', null, { stage: blocking[0]!.index });
    }
    const { reason, detail } = this.pauseCause(failed.stage);
    const others = blocking.filter(({ stage }) => stage.status !== 'PENDING').length - 1;
    const more = others > 0 ? `${others + 1} members need a decision.` : null;
    this.deps.logger.info('Team wave ended', {
      teamExecutionId: execution.id,
      stages: wave,
      pause: reason,
      blocking: others + 1,
    });
    return this.pause(execution, reason, [detail, more].filter(Boolean).join(' ') || null, {
      stage: failed.index,
    });
  }

  private pauseCause(stage: TeamStage): { reason: TeamPauseReason; detail: string | null } {
    if ((stage.launchError ?? null) !== null) {
      return { reason: 'launch-failed', detail: stage.launchError! };
    }
    switch (stage.status) {
      case 'FAILED':
        return { reason: 'stage-failed', detail: `Exit code ${stage.exitCode ?? 'unknown'}.` };
      case 'UNTRACKED':
        return { reason: 'stage-untracked', detail: null };
      default:
        return { reason: 'stage-interrupted', detail: null };
    }
  }

  /** Every member of `wave` is done: the next wave, or the end of the team. */
  private async advance(execution: TeamExecution, wave: number[]): Promise<TeamExecution> {
    const last = Math.max(-1, ...wave);
    const next = teamWaves(execution.stages).find((group) => group[0]! > last);
    if (next === undefined) return this.finishStages(execution);
    this.deps.logger.info('Team wave ended', {
      teamExecutionId: execution.id,
      stages: wave,
      next: next,
    });
    if (execution.advance === 'manual') {
      return this.pause(
        { ...execution, currentStage: next[0]!, runningStages: next },
        'manual-advance',
        null,
        { stage: next[0]! },
      );
    }
    return this.launchWave(execution, next);
  }

  /** The team runs again after a decision. */
  private resumed(execution: TeamExecution): TeamExecution {
    return { ...execution, status: 'RUNNING', pause: null, pauseDetail: null };
  }

  /** Stops a running member with Ctrl+C; a failure is only logged. */
  private async stopRun(execution: TeamExecution, stage: TeamStage): Promise<void> {
    const runId = stage.executionIds.at(-1);
    if (runId === undefined) return;
    await this.deps.runs
      .cancel(targetOf(execution), runId)
      .catch((error: unknown) =>
        this.deps.logger.debug('Team stage cancel skipped', { error: describeError(error) }),
      );
  }

  /** Only the latest run of a running stage changes it; older runs were replaced. */
  private isLatestRun(found: { execution: TeamExecution; index: number }, runId: string): boolean {
    const stage = found.execution.stages[found.index]!;
    return stage.status === 'RUNNING' && stage.executionIds.at(-1) === runId;
  }

  /** Every member ended: what Git shows changed, then Preflight when it was approved. */
  private async finishStages(execution: TeamExecution): Promise<TeamExecution> {
    const first = execution.stages.find((stage) => stage.executionIds.length > 0);
    const evidence = first
      ? await this.evidence(execution, first.sessionIds[0] ?? null)
      : { changedFiles: [], commits: [] };
    const used = new Map(
      execution.stages
        .filter((stage) => stage.profileId !== null && stage.executionIds.length > 0)
        .map((stage) => [stage.profileId!, stage]),
    );
    const usage = (await this.profiles().catch(() => [] as TeamProfileOption[]))
      .filter((profile) => used.has(profile.id))
      .map((profile) => ({
        profileId: profile.id,
        profileName: profile.displayName,
        provider: profile.provider,
        usedPercent: profile.usedPercent,
      }));
    const summarized: TeamExecution = {
      ...execution,
      currentStage: null,
      runningStages: [],
      summary: { ...evidence, usage },
    };
    if (summarized.preflight !== null) return this.runPreflight(summarized);
    return this.complete(summarized);
  }

  /** Queues the approved Preflight profile with the digests the user authorized. */
  private async runPreflight(execution: TeamExecution): Promise<TeamExecution> {
    const preflight = execution.preflight!;
    try {
      const job = await this.deps.jobs.create({
        type: 'PREFLIGHT',
        selection: {
          workspaceId: preflight.workspaceId,
          profileId: preflight.profileId,
          checkIds: null,
          authorizations: preflight.authorizations,
        },
      });
      return this.save({
        ...execution,
        status: 'CHECKING',
        pause: null,
        pauseDetail: null,
        currentStage: null,
        runningStages: [],
        preflight: { ...preflight, jobId: job.id, result: 'running' },
      });
    } catch (error) {
      // Checks that changed since the approval need a new authorization in Preflight.
      const result =
        error instanceof AtlasError && error.code === 'PREFLIGHT_AUTHORIZATION_REQUIRED'
          ? ('needs-authorization' as const)
          : ('not-run' as const);
      this.deps.logger.warn('Team Preflight could not start', {
        teamExecutionId: execution.id,
        error: describeError(error),
      });
      return this.complete({ ...execution, preflight: { ...preflight, result } });
    }
  }

  /** The result now awaits the user's review (FR-012); the task stays open. */
  private async complete(execution: TeamExecution): Promise<TeamExecution> {
    const completed = await this.save({
      ...execution,
      status: 'REVIEW_REQUIRED',
      pause: null,
      pauseDetail: null,
      currentStage: null,
      runningStages: [],
      stages: execution.stages.map((stage) => ({ ...stage, attention: null })),
      finishedAt: this.timestamp(),
    });
    await this.notify(
      completed,
      'ACTION_REQUIRED',
      'ATLAS team finished: review required',
      'finished. Review the result before marking the task done.',
    );
    return completed;
  }

  /** `stage` is the member the user must look at; the notification names it and opens it. */
  private async pause(
    execution: TeamExecution,
    reason: TeamPauseReason,
    detail: string | null,
    { notify = true, stage }: { notify?: boolean; stage?: number } = {},
  ): Promise<TeamExecution> {
    const paused = await this.save({
      ...execution,
      status: 'PAUSED',
      pause: reason,
      pauseDetail: detail,
    });
    if (notify) {
      const member = paused.stages[stage ?? paused.currentStage ?? -1];
      await this.notify(
        paused,
        reason === 'manual-advance' ? 'INFO' : 'ACTION_REQUIRED',
        'ATLAS team needs your decision',
        `${PAUSE_MESSAGES[reason]}${member ? ` (${TEAM_ROLE_LABELS[member.role]})` : ''}. Open the task to continue, retry or cancel.`,
        { stage },
      );
    }
    return paused;
  }

  private async notify(
    execution: TeamExecution,
    type: CreateNotificationInput['type'],
    title: string,
    text: string,
    options: { stage?: number } = {},
  ): Promise<void> {
    try {
      const target = await this.deps.resolveContextTarget(targetOf(execution));
      const task = await this.deps.context.getTask(target, execution.taskId);
      const named = options.stage === undefined ? undefined : execution.stages[options.stage];
      // A member that never started has no terminal: the latest member that ran is opened.
      const stage =
        (named?.executionIds.length ? named : undefined) ??
        execution.stages[execution.currentStage ?? -1] ??
        [...execution.stages].reverse().find((item) => item.executionIds.length > 0);
      const runId = stage?.executionIds.at(-1);
      await this.deps.publishNotification({
        type,
        category: 'AGENT',
        title: truncate(title, NOTIFICATION_TITLE_MAX),
        message: truncate(`The team for “${task.title}” ${text}`, NOTIFICATION_MESSAGE_MAX),
        projectId: execution.projectId,
        sourceName: target.label,
        taskId: execution.id,
        // Opens the task, where the team's progress and decisions are shown.
        action:
          runId === undefined || stage?.terminalId == null
            ? null
            : {
                type: 'task-execution',
                executionId: runId,
                taskId: execution.taskId,
                projectId: execution.projectId,
                workspacePath: execution.workspacePath,
                terminalId: stage.terminalId,
              },
      });
    } catch (error) {
      this.deps.logger.warn('Team notification failed', { error: describeError(error) });
    }
  }

  /** Recomputes the attention of the members of one execution; saves only on change. */
  private async refreshAttention(
    execution: TeamExecution,
    thresholdMs: number,
    minutes: number,
  ): Promise<void> {
    const now = this.deps.now();
    const wave = currentWaveStages(execution);
    let changed = false;
    const raised: number[] = [];
    const stages = execution.stages.map((stage, index) => {
      const current = stage.attention ?? null;
      const computed = wave.includes(index) ? this.attentionOf(stage, now, thresholdMs) : null;
      let next: TeamStageAttention | null;
      if (computed === null) next = null;
      else if (current !== null && current.reason === computed.reason) next = current;
      else next = { ...computed, notifiedAt: null };
      // One notification per episode, while the team runs (a pause already asked).
      if (next !== null && next.notifiedAt === null && execution.status === 'RUNNING') {
        next = { ...next, notifiedAt: now.toISOString() };
        raised.push(index);
      }
      if (next !== current) changed = true;
      return next === current ? stage : { ...stage, attention: next };
    });
    if (!changed) return;
    const saved = await this.save({ ...execution, stages });
    for (const index of raised) {
      const stage = saved.stages[index]!;
      this.deps.logger.info('Team attention raised', {
        teamExecutionId: saved.id,
        stage: index,
        role: stage.role,
        reason: stage.attention!.reason,
      });
      await this.notifyAttention(saved, index, minutes);
    }
  }

  /** Whether a member of the current wave needs the user now (SDD-028 B). */
  private attentionOf(
    stage: TeamStage,
    now: Date,
    thresholdMs: number,
  ): Omit<TeamStageAttention, 'notifiedAt'> | null {
    const elapsed = (since: number) => now.getTime() - since >= thresholdMs;
    if (stage.status === 'RUNNING') {
      const output =
        stage.terminalId === null ? null : this.deps.terminals.lastOutputAt(stage.terminalId);
      const since = latestTime(output, stage.startedAt, stage.seenAt);
      if (!Number.isFinite(since) || !elapsed(since)) return null;
      return { reason: 'quiet', since: new Date(since).toISOString() };
    }
    // A member the user took as finished needs nothing more.
    if (!ENDED.includes(stage.status) || (stage.acceptedAt ?? null) !== null) return null;
    const ended = latestTime(stage.endedAt ?? stage.startedAt);
    if (!Number.isFinite(ended)) return null;
    // Opened or reviewed since it ended: nothing left to see.
    const reviewed =
      stage.terminalId === null ? null : this.deps.terminals.reviewedAt(stage.terminalId);
    if (latestTime(stage.seenAt, reviewed) >= ended) return null;
    if (!elapsed(ended)) return null;
    return { reason: 'unseen', since: new Date(ended).toISOString() };
  }

  /** "An agent needs your attention", naming the member; never terminal output (SDD-028 Q6). */
  private async notifyAttention(
    execution: TeamExecution,
    index: number,
    minutes: number,
  ): Promise<void> {
    const stage = execution.stages[index]!;
    try {
      const target = await this.deps.resolveContextTarget(targetOf(execution));
      const task = await this.deps.context.getTask(target, execution.taskId);
      const unit = minutes === 1 ? 'minute' : 'minutes';
      const what =
        stage.attention?.reason === 'quiet'
          ? `has printed nothing for ${minutes} ${unit}`
          : `ended ${minutes} ${unit} ago and was not opened`;
      await this.deps.publishNotification({
        type: 'ACTION_REQUIRED',
        category: 'AGENT',
        title: 'An agent needs your attention',
        message: truncate(
          `The ${TEAM_ROLE_LABELS[stage.role]} of “${task.title}” ${what}.`,
          NOTIFICATION_MESSAGE_MAX,
        ),
        projectId: execution.projectId,
        sourceName: target.label,
        taskId: execution.id,
        action: { type: 'agents-console', teamExecutionId: execution.id, stageIndex: index },
        dedupeKey: `team-attention:${execution.id}:${index}:${stage.executionIds.length}`,
      });
    } catch (error) {
      this.deps.logger.warn('Team attention notification failed', {
        teamExecutionId: execution.id,
        stage: index,
        error: describeError(error),
      });
    }
  }

  /** What Git shows changed since a member's AI session started (FR-012). */
  private async evidence(
    execution: TeamExecution,
    sessionId: string | null,
  ): Promise<Pick<TeamStage, 'changedFiles' | 'commits'>> {
    if (sessionId === null) return { changedFiles: [], commits: [] };
    try {
      const target = await this.workTarget(execution);
      const evidence = await this.deps.context.sessionEvidence(target, sessionId);
      return {
        changedFiles: evidence.changedFiles.slice(0, TEAM_SUMMARY_FILES_MAX),
        commits: evidence.commits.slice(0, 50),
      };
    } catch (error) {
      this.deps.logger.debug('Team stage evidence unavailable', { error: describeError(error) });
      return { changedFiles: [], commits: [] };
    }
  }

  private withStage(
    execution: TeamExecution,
    index: number,
    patch: Partial<TeamStage>,
  ): TeamExecution {
    return {
      ...execution,
      stages: execution.stages.map((stage, position) =>
        position === index ? { ...stage, ...patch } : stage,
      ),
    };
  }

  /** The team and stage a task execution belongs to (a cancelled team still records it). */
  private async findStage(
    run: Pick<TaskExecution, 'id' | 'taskId'>,
  ): Promise<{ execution: TeamExecution; index: number } | null> {
    for (const execution of await this.deps.store.listForTask(run.taskId, TEAM_HISTORY_LIMIT)) {
      const index = execution.stages.findIndex((stage) => stage.executionIds.includes(run.id));
      if (index !== -1) return { execution, index };
    }
    return null;
  }

  /** The profiles with their latest subscription use; never converted to money. */
  /** The team's context target, in its worktree when it has one (PLAN-067). */
  private async workTarget(execution: TeamExecution): Promise<ResolvedTarget> {
    const target = await this.deps.resolveContextTarget(targetOf(execution));
    return execution.worktree ? { ...target, directory: execution.worktree.path } : target;
  }

  /** Visible account profiles with their latest known subscription use (AI Team). */
  profileOptions(): Promise<TeamProfileOption[]> {
    return this.profiles();
  }

  private async profiles(): Promise<TeamProfileOption[]> {
    const overview = await this.deps.usage();
    return overview.profiles
      .filter((report) => !report.profile.hidden)
      .map((report) => {
        const current = report.windows.filter((window) => window.state === 'current');
        return {
          id: report.profile.id,
          provider: report.profile.providerId,
          displayName: report.profile.displayName,
          status: report.profile.status,
          plan: report.profile.plan,
          usedPercent:
            current.length === 0 ? null : Math.max(...current.map((window) => window.usedPercent)),
          limited: report.profile.status === 'LIMITED',
        };
      });
  }

  /** The project's Preflight profiles and what each would need authorized (FR-007 step 7). */
  private async preflightOption(target: ResolvedTarget): Promise<TeamPreflightOption | null> {
    if (target.owner.projectId === null) return null;
    try {
      const workspace = await this.deps.preflight.openProject(target.owner.projectId);
      const details = await this.deps.preflight.workspace(workspace.id);
      if (details.config.profiles.length === 0) return null;
      const profiles = [];
      for (const profile of details.config.profiles) {
        const plan = await this.deps.preflight.plan({
          workspaceId: workspace.id,
          profileId: profile.id,
          checkIds: null,
        });
        profiles.push({
          id: profile.id,
          name: profile.name,
          checks: plan.checks.map((check) => ({
            checkId: check.checkId,
            name: check.name,
            digest: check.digest,
            authorization: check.authorization,
            warnings: check.warnings,
          })),
        });
      }
      return { workspaceId: workspace.id, profiles };
    } catch (error) {
      this.deps.logger.debug('Preflight is not available for the team', {
        error: describeError(error),
      });
      return null;
    }
  }

  /** The approved Preflight belongs to the task's project. */
  private async checkPreflight(
    target: ResolvedTarget,
    preflight: { workspaceId: string; profileId: string },
  ): Promise<void> {
    if (target.owner.projectId === null) {
      throw invalid('preflight', 'Preflight at the end is available for projects only.');
    }
    const workspace = await this.deps.preflight.openProject(target.owner.projectId);
    const details = await this.deps.preflight.workspace(workspace.id);
    if (
      workspace.id !== preflight.workspaceId ||
      !details.config.profiles.some((profile) => profile.id === preflight.profileId)
    ) {
      throw invalid('preflight', 'Choose a Preflight profile of this project.');
    }
  }

  private async owned(rawTarget: ContextTarget, id: string): Promise<TeamExecution> {
    const target = await this.deps.resolveContextTarget(rawTarget);
    const execution = await this.deps.store.get(id);
    if (
      execution === null ||
      execution.projectId !== target.owner.projectId ||
      execution.workspacePath !== target.owner.workspacePath
    ) {
      throw new AtlasError('TEAM_EXECUTION_NOT_FOUND');
    }
    return execution;
  }

  private async save(execution: TeamExecution): Promise<TeamExecution> {
    await this.deps.store.update(execution);
    this.deps.onChange(execution);
    return execution;
  }

  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private timestamp(): string {
    return this.deps.now().toISOString();
  }
}

const invalid = (field: string, message: string) =>
  new AtlasError('VALIDATION_FAILED', message, { issues: [{ field, message }] });
