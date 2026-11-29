import {
  AnalyzeTeamRequestSchema,
  CreateTeamRequestSchema,
  ExecuteTeamRequestSchema,
  ListTeamRequestsSchema,
  TEAM_LEADER_TIMEOUT_MINUTES,
  TEAM_ROLE_LABELS,
  TeamRequestIdSchema,
  UpdateTeamRequestSchema,
  TEAM_WAVE_ORDER_MESSAGE,
  parseInput,
  wavesAreContiguous,
  type AiProvider,
  type ApproveTeamPlanInput,
  type ProjectWorktree,
  type TeamAdvanceMode,
  type TeamExecution,
  type TeamExecutionStatus,
  type TeamLeaderPlan,
  type TeamPlanAgent,
  type TeamRequest,
  type TeamRequestLeader,
  type TeamRequestOptions,
  type UsageProfile,
} from '@atlas/contracts';
import { AtlasError, describeError, type Logger } from '@atlas/shared';
import {
  TEAM_LEADER_JSON_SCHEMA,
  agentStageBrief,
  buildTeamLeaderPrompt,
  keepAgents,
  parseTeamLeaderAnswer,
  planWaves,
  teamTaskObjective,
} from './team-request.js';
import { waveOverlaps } from './team-plan.js';

const PROVIDER_NAMES: Record<AiProvider, string> = { claude: 'Claude Code', codex: 'Codex' };

/**
 * The waves of the kept agents, in the plan's order (SDD-028). Without any choice of the user,
 * the leader's waves are separated again, because the tasks of left-out agents move to kept
 * ones. Otherwise each agent takes the user's wave, or the leader's when the user left it
 * unset, and the grouping is refused when out of order or when agents of one wave name the
 * same files.
 */
function keptAgentWaves(
  plan: TeamLeaderPlan,
  choices: readonly { key: string; wave?: number | null }[],
): (number | null)[] {
  const order = plan.agents.map((agent) => agent.key);
  const chosen = [...choices].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  const agents: TeamPlanAgent[] = keepAgents(
    plan,
    chosen.map((choice) => choice.key),
  );
  if (!chosen.some((choice) => choice.wave !== undefined)) {
    return planWaves(
      agents,
      agents.map((agent) => agent.wave ?? null),
      [],
    );
  }
  const waves = agents.map((agent) => {
    const choice = chosen.find((item) => item.key === agent.key)?.wave;
    return choice === undefined ? (agent.wave ?? null) : choice;
  });
  if (!wavesAreContiguous(waves)) throw invalid('agents', TEAM_WAVE_ORDER_MESSAGE);
  const overlap = waveOverlaps(
    agents.map((agent, index) => ({
      wave: waves[index],
      files: agent.tasks.flatMap((task) => task.files),
    })),
  )[0];
  if (overlap !== undefined) {
    const [a, b] = overlap;
    throw invalid(
      'agents',
      `Agents ${TEAM_ROLE_LABELS[agents[a]!.role]} and ${TEAM_ROLE_LABELS[agents[b]!.role]} name the same files. Put them in different waves.`,
    );
  }
  return waves;
}

/** The user's Run team choice, kept while the worktree is prepared (PLAN-067). */
interface PendingExecution {
  executionRequestId: string;
  agents: {
    key: string;
    provider: AiProvider;
    profileId: string | null;
    /** The user's grouping (SDD-028); absent: the leader's. */
    wave?: number | null;
  }[];
  advance: TeamAdvanceMode;
}

/** A request as stored; the team's status is read from its execution when listed. */
export type StoredTeamRequest = Omit<TeamRequest, 'teamStatus'> & {
  pendingExecution?: PendingExecution | null;
};

export interface TeamRequestStore {
  /** Newest first. */
  listForProject(projectId: string): Promise<StoredTeamRequest[]>;
  listAnalyzing(): Promise<StoredTeamRequest[]>;
  get(id: string): Promise<StoredTeamRequest | null>;
  insert(request: StoredTeamRequest): Promise<void>;
  update(request: StoredTeamRequest): Promise<void>;
  /** Only the analysis job; the job may already have changed the rest of the request. */
  setJob(id: string, jobId: string): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface TeamLeaderRunRequest {
  requestId: string;
  provider: AiProvider;
  profileDirectory: string | null;
  cwd: string;
  prompt: string;
  /** The answer format, given to the CLI. */
  schema: object;
  timeoutMs: number;
  signal: AbortSignal;
  output(chunk: string): void;
  log(line: string): void;
}

export type TeamLeaderRunOutcome =
  | { kind: 'completed'; answer: unknown }
  | { kind: 'failed'; summary: string }
  | { kind: 'cancelled' }
  | { kind: 'timed-out' };

/** Runs a provider CLI without a terminal, restricted to reading the project. */
export interface TeamLeaderRunner {
  availability(provider: AiProvider): Promise<{ available: boolean; reason: string | null }>;
  /** How the CLI is kept read-only, for the leader's instructions. */
  readOnlyMode(provider: AiProvider): 'tools-restricted' | 'sandbox';
  run(request: TeamLeaderRunRequest): Promise<TeamLeaderRunOutcome>;
}

export interface TeamRequestExecutionContext {
  signal: AbortSignal;
  log(line: string): void;
  output(chunk: string): void;
  progress(stage: string): void;
}

export interface TeamRequestServiceDependencies {
  store: TeamRequestStore;
  project(
    projectId: string,
  ): Promise<{ id: string; name: string; workspacePath: string; available: boolean } | null>;
  runner: TeamLeaderRunner;
  jobs: {
    submit(requestId: string): Promise<{ id: string }>;
    cancel(jobId: string): Promise<void>;
  };
  profiles(): Promise<UsageProfile[]>;
  /** Visible profiles with their latest known subscription use. */
  profileOptions(): Promise<TeamRequestOptions['profiles']>;
  tasks: {
    create(projectId: string, input: { title: string; objective: string }): Promise<{ id: string }>;
  };
  /** Git worktrees of teams (PLAN-067). */
  worktrees: {
    create(input: {
      projectId: string;
      baseBranch?: string;
      name: string;
      teamRequestId: string;
    }): Promise<ProjectWorktree>;
    /** Queues the setup command in the worktree as a COMMAND job. */
    setup(projectId: string, worktreeId: string, command: string): Promise<{ id: string }>;
  };
  /** What a worktree can start from; null when the project is not a Git repository. */
  gitOptions(projectId: string): Promise<TeamRequestOptions['git']>;
  teams: {
    approve(input: ApproveTeamPlanInput): Promise<TeamExecution>;
    status(teamExecutionId: string): Promise<TeamExecutionStatus | null>;
  };
  /** Masks credentials in text the user pasted. */
  redact(text: string): string;
  onChanged?: (request: TeamRequest) => void;
  clock: { now(): Date };
  generateId: () => string;
  logger: Logger;
}

const EDITABLE: readonly TeamRequest['status'][] = ['DRAFT', 'PLANNED', 'ANALYSIS_FAILED'];

/**
 * The AI Team screen (SDD-005 Milestone B part 1, PLAN-066 revision 2). A request holds what
 * the user needs; the leader (Claude Code or Codex, read-only, as a background job) plans its
 * agents and tasks; the user chooses each agent's AI instance and starts the team, which
 * runs through Execute with ATLAS. Requests can wait as drafts.
 */
export class TeamRequestService {
  /** Serializes changes, so two clicks never analyze or execute a request twice. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: TeamRequestServiceDependencies) {}

  async options(projectId: string): Promise<TeamRequestOptions> {
    const [claude, codex, profiles, requests, git] = await Promise.all([
      this.deps.runner.availability('claude'),
      this.deps.runner.availability('codex'),
      this.deps.profileOptions(),
      this.deps.store.listForProject(projectId),
      this.deps.gitOptions(projectId).catch(() => null),
    ]);
    return {
      providers: [
        { provider: 'claude', ...claude },
        { provider: 'codex', ...codex },
      ],
      profiles,
      lastLeader: requests[0]?.leader ?? null,
      git,
    };
  }

  async list(input: unknown): Promise<TeamRequest[]> {
    const { projectId } = parseInput(ListTeamRequestsSchema, input);
    const stored = await this.deps.store.listForProject(projectId);
    return Promise.all(stored.map((request) => this.view(request)));
  }

  create(input: unknown): Promise<TeamRequest> {
    return this.exclusive(async () => {
      const value = parseInput(CreateTeamRequestSchema, input);
      const project = await this.requireProject(value.projectId);
      await this.checkLeader(value.leader);
      if (value.analyze) await this.checkRunner(value.leader.provider);
      const now = this.now();
      const request: StoredTeamRequest = {
        id: this.deps.generateId(),
        projectId: project.id,
        title: value.title,
        context: this.deps.redact(value.context),
        leader: value.leader,
        status: 'DRAFT',
        plan: null,
        answers: null,
        jobId: null,
        failure: null,
        taskId: null,
        teamExecutionId: null,
        worktreeId: null,
        preparation: null,
        createdAt: now,
        updatedAt: now,
        analyzedAt: null,
      };
      await this.deps.store.insert(request);
      this.deps.logger.info('Team request created', {
        teamRequestId: request.id,
        projectId: project.id,
        provider: request.leader.provider,
      });
      if (!value.analyze) return this.changed(request);
      return this.startAnalysis(request, null);
    });
  }

  update(input: unknown): Promise<TeamRequest> {
    return this.exclusive(async () => {
      const value = parseInput(UpdateTeamRequestSchema, input);
      const request = await this.require(value.id);
      if (!EDITABLE.includes(request.status)) {
        throw invalid('id', 'This request cannot be changed now.');
      }
      if (value.leader !== undefined) await this.checkLeader(value.leader);
      const context =
        value.context === undefined ? request.context : this.deps.redact(value.context);
      const leader = value.leader ?? request.leader;
      // Another request or leader makes the plan and its questions stale.
      const stale =
        context !== request.context ||
        leader.provider !== request.leader.provider ||
        leader.profileId !== request.leader.profileId;
      const updated: StoredTeamRequest = {
        ...request,
        title: value.title ?? request.title,
        context,
        leader,
        ...(stale
          ? { status: 'DRAFT' as const, plan: null, answers: null, failure: null, analyzedAt: null }
          : {}),
        updatedAt: this.now(),
      };
      await this.deps.store.update(updated);
      return this.changed(updated);
    });
  }

  remove(input: unknown): Promise<void> {
    return this.exclusive(async () => {
      const id = parseInput(TeamRequestIdSchema, input);
      const request = await this.require(id);
      if (request.status === 'ANALYZING') {
        throw invalid('id', 'Cancel the analysis before removing the request.');
      }
      // A started team keeps running with its task; only the request goes away.
      await this.deps.store.remove(id);
      this.deps.logger.info('Team request removed', { teamRequestId: id });
    });
  }

  analyze(input: unknown): Promise<TeamRequest> {
    return this.exclusive(async () => {
      const value = parseInput(AnalyzeTeamRequestSchema, input);
      const request = await this.require(value.id);
      if (!EDITABLE.includes(request.status)) {
        throw invalid('id', 'This request is being analyzed or its team was started.');
      }
      await this.checkLeader(request.leader);
      await this.checkRunner(request.leader.provider);
      const answers = value.answers === undefined ? request.answers : value.answers?.trim() || null;
      return this.startAnalysis(request, answers === null ? null : this.deps.redact(answers));
    });
  }

  async cancel(input: unknown): Promise<TeamRequest> {
    const id = parseInput(TeamRequestIdSchema, input);
    const request = await this.require(id);
    if (request.status !== 'ANALYZING') throw invalid('id', 'The analysis already finished.');
    if (request.jobId !== null) await this.deps.jobs.cancel(request.jobId);
    return this.view(await this.require(id));
  }

  /** Starts the team with the AI instance the user chose for each kept agent. */
  execute(input: unknown): Promise<TeamRequest> {
    return this.exclusive(async () => {
      const value = parseInput(ExecuteTeamRequestSchema, input);
      const request = await this.require(value.id);
      if (request.status === 'EXECUTED') return this.view(request);
      if (request.status !== 'PLANNED' || request.plan === null) {
        throw invalid('id', 'Analyze the request and review its plan first.');
      }
      if (request.preparation !== null && request.preparation.failure === null) {
        throw invalid('id', 'The worktree is being prepared; the team starts when it is ready.');
      }
      const plan = request.plan;
      const unknown = value.agents.find(
        (agent) => !plan.agents.some((item) => item.key === agent.key),
      );
      if (unknown !== undefined) throw invalid('agents', 'The plan changed. Review it again.');
      // Checked before anything starts: a worktree setup would only report it later.
      keptAgentWaves(plan, value.agents);
      const pending: PendingExecution = {
        executionRequestId: value.executionRequestId,
        agents: value.agents,
        advance: value.advance,
      };
      let current: StoredTeamRequest = { ...request, preparation: null };
      if (value.worktree !== null) {
        // A failed earlier start reuses its worktree (PLAN-067).
        if (current.worktreeId === null) {
          const worktree = await this.deps.worktrees.create({
            projectId: request.projectId,
            ...(value.worktree.baseBranch === undefined
              ? {}
              : { baseBranch: value.worktree.baseBranch }),
            name: request.title,
            teamRequestId: request.id,
          });
          current = { ...current, worktreeId: worktree.id };
          await this.deps.store.update({ ...current, updatedAt: this.now() });
        }
        if (value.worktree.setupCommand !== null) {
          const job = await this.deps.worktrees.setup(
            request.projectId,
            current.worktreeId!,
            value.worktree.setupCommand,
          );
          const preparing: StoredTeamRequest = {
            ...current,
            preparation: { jobId: job.id, failure: null },
            pendingExecution: pending,
            updatedAt: this.now(),
          };
          await this.deps.store.update(preparing);
          this.deps.logger.info('Team worktree preparing', {
            teamRequestId: request.id,
            jobId: job.id,
          });
          return this.changed(preparing);
        }
      } else if (current.worktreeId !== null) {
        throw invalid('worktree', 'This request already has a worktree; run the team there.');
      }
      return this.startTeam(current, pending);
    });
  }

  /**
   * The worktree's setup command ended (its COMMAND job). Success starts the team that was
   * waiting; anything else is recorded, and running the team again retries.
   */
  setupFinished(
    requestId: string,
    jobId: string,
    status: 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED',
    errorSummary: string | null,
  ): Promise<void> {
    return this.exclusive(async () => {
      const request = await this.deps.store.get(requestId);
      if (request === null || request.preparation?.jobId !== jobId) return;
      if (request.preparation.failure !== null || request.status !== 'PLANNED') return;
      const pending = request.pendingExecution;
      if (status !== 'COMPLETED' || pending === undefined || pending === null) {
        const failure =
          status === 'CANCELLED'
            ? 'The worktree setup was cancelled. Run the team again to retry.'
            : `The worktree setup did not finish${errorSummary ? `: ${errorSummary}` : '.'} Run the team again to retry.`;
        const failed: StoredTeamRequest = {
          ...request,
          preparation: { jobId, failure },
          updatedAt: this.now(),
        };
        await this.deps.store.update(failed);
        this.changed(failed);
        return;
      }
      try {
        await this.startTeam({ ...request, preparation: null }, pending);
      } catch (error) {
        const failure = `The team could not start: ${
          error instanceof AtlasError ? error.message : 'unexpected error'
        }`;
        this.deps.logger.warn('Team could not start after its worktree setup', {
          teamRequestId: requestId,
          error: describeError(error),
        });
        const failed: StoredTeamRequest = {
          ...(await this.require(requestId)),
          preparation: { jobId, failure },
          updatedAt: this.now(),
        };
        await this.deps.store.update(failed);
        this.changed(failed);
      }
    });
  }

  private async startTeam(
    request: StoredTeamRequest,
    pending: PendingExecution,
  ): Promise<TeamRequest> {
    const plan = request.plan!;
    const order = plan.agents.map((agent) => agent.key);
    const chosen = [...pending.agents].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    const agents = keepAgents(
      plan,
      chosen.map((agent) => agent.key),
    );
    const project = await this.requireProject(request.projectId);
    // Recorded before the team starts: a failed start reuses the task on the next click.
    const taskId =
      request.taskId ??
      (
        await this.deps.tasks.create(project.id, {
          title: request.title,
          objective: teamTaskObjective(plan, agents),
        })
      ).id;
    const executed: StoredTeamRequest = { ...request, taskId, updatedAt: this.now() };
    await this.deps.store.update(executed);
    const waves = keptAgentWaves(plan, chosen);
    const team = await this.deps.teams.approve({
      requestId: pending.executionRequestId,
      target: { projectId: project.id },
      taskId,
      stages: agents.map((agent, index) => {
        const choice = chosen.find((item) => item.key === agent.key)!;
        const wave = waves[index] ?? null;
        return {
          role: agent.role,
          provider: choice.provider,
          ...(choice.profileId === null ? {} : { profileId: choice.profileId }),
          brief: agentStageBrief(agent),
          ...(wave === null ? {} : { wave }),
        };
      }),
      advance: pending.advance,
      ...(request.worktreeId === null ? {} : { worktreeId: request.worktreeId }),
      preflight: null,
    });
    const started: StoredTeamRequest = {
      ...executed,
      status: 'EXECUTED',
      teamExecutionId: team.id,
      preparation: null,
      pendingExecution: null,
      updatedAt: this.now(),
    };
    await this.deps.store.update(started);
    this.deps.logger.info('Team request executed', {
      teamRequestId: request.id,
      teamExecutionId: team.id,
      agents: agents.length,
      worktree: request.worktreeId !== null,
    });
    return this.changed(started);
  }

  // Background job (SDD-012) ---------------------------------------------------

  /** Checks that a job may run this analysis; what the job shows in lists. */
  async jobPreparation(
    requestId: string,
  ): Promise<{ title: string; projectId: string; workspacePath: string }> {
    const request = await this.require(requestId);
    if (request.status !== 'ANALYZING' || request.jobId !== null) {
      throw new AtlasError('JOB_TRANSITION_INVALID', 'This analysis was already submitted.');
    }
    const project = await this.requireProject(request.projectId);
    return {
      title: `Team plan: ${request.title}`.slice(0, 120),
      projectId: project.id,
      workspacePath: project.workspacePath,
    };
  }

  /** Runs the leader; called by the analysis job. */
  async run(
    requestId: string,
    context: TeamRequestExecutionContext,
  ): Promise<{ status: 'COMPLETED' | 'FAILED' | 'CANCELLED'; errorSummary: string | null }> {
    const request = await this.require(requestId);
    if (request.status !== 'ANALYZING') {
      return { status: 'FAILED', errorSummary: 'This request is not waiting for its leader.' };
    }
    try {
      return await this.runLeader(request, context);
    } catch (error) {
      this.deps.logger.warn('Team leader failed', {
        teamRequestId: request.id,
        error: describeError(error),
      });
      const summary = context.signal.aborted
        ? 'The analysis was cancelled.'
        : 'The analysis failed unexpectedly.';
      await this.fail(request.id, summary);
      return { status: context.signal.aborted ? 'CANCELLED' : 'FAILED', errorSummary: summary };
    }
  }

  /** A job that ended without running the leader (cancelled while queued, interrupted). */
  async jobFinished(
    requestId: string,
    jobStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED',
    errorSummary: string | null,
  ): Promise<void> {
    const request = await this.deps.store.get(requestId);
    if (request === null || request.status !== 'ANALYZING') return;
    const summary =
      jobStatus === 'CANCELLED'
        ? 'The analysis was cancelled.'
        : jobStatus === 'INTERRUPTED'
          ? 'ATLAS stopped before the analysis finished.'
          : (errorSummary ?? 'The analysis ended without a plan.');
    await this.fail(requestId, summary);
  }

  /** After a restart nothing can still be analyzing. */
  async recover(): Promise<void> {
    for (const request of await this.deps.store.listAnalyzing()) {
      await this.fail(request.id, 'ATLAS stopped before the analysis finished.');
    }
  }

  // ---------------------------------------------------------------------------

  private async startAnalysis(
    request: StoredTeamRequest,
    answers: string | null,
  ): Promise<TeamRequest> {
    const queued: StoredTeamRequest = {
      ...request,
      status: 'ANALYZING',
      answers,
      jobId: null,
      failure: null,
      updatedAt: this.now(),
    };
    await this.deps.store.update(queued);
    try {
      const job = await this.deps.jobs.submit(queued.id);
      // The job may already have started, or even finished: only its id is written.
      await this.deps.store.setJob(queued.id, job.id);
      this.deps.logger.info('Team leader queued', { teamRequestId: queued.id, jobId: job.id });
      return this.changed(await this.require(queued.id));
    } catch (error) {
      await this.fail(queued.id, 'The analysis could not be queued.');
      throw error;
    }
  }

  private async runLeader(
    request: StoredTeamRequest,
    context: TeamRequestExecutionContext,
  ): Promise<{ status: 'COMPLETED' | 'FAILED' | 'CANCELLED'; errorSummary: string | null }> {
    const name = PROVIDER_NAMES[request.leader.provider];
    const project = await this.deps.project(request.projectId);
    if (project === null || !project.available) {
      return this.failed(request.id, 'The project folder is not available.');
    }
    let profileDirectory: string | null = null;
    if (request.leader.profileId !== null) {
      const profile = (await this.deps.profiles()).find(
        (item) =>
          item.id === request.leader.profileId && item.providerId === request.leader.provider,
      );
      if (profile === undefined) {
        return this.failed(request.id, 'The account chosen for the leader no longer exists.');
      }
      profileDirectory = profile.profileDirectory;
    }
    const readOnlyMode = this.deps.runner.readOnlyMode(request.leader.provider);
    context.log(
      readOnlyMode === 'tools-restricted'
        ? `ATLAS: starting ${name} as team leader with file reading and search tools only.`
        : `ATLAS: starting ${name} as team leader in its read-only sandbox.`,
    );
    context.progress(`Planning with ${name}`);
    const outcome = await this.deps.runner.run({
      requestId: request.id,
      provider: request.leader.provider,
      profileDirectory,
      cwd: project.workspacePath,
      prompt: buildTeamLeaderPrompt({
        projectName: project.name,
        title: request.title,
        context: request.context,
        answers: request.answers,
        previousQuestions: request.plan?.questions ?? [],
        readOnlyMode,
      }),
      schema: TEAM_LEADER_JSON_SCHEMA,
      timeoutMs: TEAM_LEADER_TIMEOUT_MINUTES * 60_000,
      signal: context.signal,
      output: (chunk) => context.output(chunk),
      log: (line) => context.log(line),
    });
    switch (outcome.kind) {
      case 'cancelled':
        await this.fail(request.id, 'The analysis was cancelled.');
        return { status: 'CANCELLED', errorSummary: 'The analysis was cancelled.' };
      case 'timed-out':
        return this.failed(
          request.id,
          `The leader did not finish within ${TEAM_LEADER_TIMEOUT_MINUTES} minutes.`,
        );
      case 'failed':
        return this.failed(request.id, outcome.summary);
      case 'completed':
        break;
    }
    const parsed = parseTeamLeaderAnswer(outcome.answer);
    if ('error' in parsed) return this.failed(request.id, parsed.error);
    const current = await this.require(request.id);
    const planned: StoredTeamRequest = {
      ...current,
      status: 'PLANNED',
      plan: parsed.plan,
      failure: null,
      analyzedAt: this.now(),
      updatedAt: this.now(),
    };
    await this.deps.store.update(planned);
    this.changed(planned);
    this.deps.logger.info('Team plan ready', {
      teamRequestId: request.id,
      agents: parsed.plan.agents.length,
      questions: parsed.plan.questions.length,
    });
    const summary = `${parsed.plan.agents.length} agent${parsed.plan.agents.length === 1 ? '' : 's'} planned.`;
    return { status: 'COMPLETED', errorSummary: summary };
  }

  private async failed(
    requestId: string,
    summary: string,
  ): Promise<{ status: 'FAILED'; errorSummary: string }> {
    await this.fail(requestId, summary);
    return { status: 'FAILED', errorSummary: summary };
  }

  /** The analysis ended without a plan; an earlier plan is kept for reference. */
  private async fail(requestId: string, failure: string): Promise<void> {
    const request = await this.deps.store.get(requestId);
    if (request === null || request.status !== 'ANALYZING') return;
    const failed: StoredTeamRequest = {
      ...request,
      status: 'ANALYSIS_FAILED',
      failure,
      updatedAt: this.now(),
    };
    await this.deps.store.update(failed);
    this.changed(failed);
    this.deps.logger.info('Team leader ended without a plan', { teamRequestId: requestId });
  }

  private async checkRunner(provider: AiProvider): Promise<void> {
    const availability = await this.deps.runner.availability(provider);
    if (!availability.available) {
      throw invalid(
        'leader',
        availability.reason ?? `${PROVIDER_NAMES[provider]} cannot plan this request.`,
      );
    }
  }

  private async checkLeader(leader: TeamRequestLeader): Promise<void> {
    if (leader.profileId === null) return;
    const profile = (await this.deps.profiles()).find(
      (item) => item.id === leader.profileId && item.providerId === leader.provider && !item.hidden,
    );
    if (profile === undefined) {
      throw invalid('leader', `Choose an account of ${PROVIDER_NAMES[leader.provider]}.`);
    }
  }

  private async view(request: StoredTeamRequest): Promise<TeamRequest> {
    const teamStatus =
      request.teamExecutionId === null
        ? null
        : await this.deps.teams.status(request.teamExecutionId).catch(() => null);
    return { ...publicRequest(request), teamStatus };
  }

  private changed(request: StoredTeamRequest): TeamRequest {
    const view: TeamRequest = { ...publicRequest(request), teamStatus: null };
    try {
      this.deps.onChanged?.(view);
    } catch (error) {
      this.deps.logger.warn('Team request listener failed', { error: describeError(error) });
    }
    return view;
  }

  private async require(id: string): Promise<StoredTeamRequest> {
    const request = await this.deps.store.get(id);
    if (request === null) throw new AtlasError('TEAM_REQUEST_NOT_FOUND');
    // Stored before 0.52.0: no worktree fields yet.
    return {
      ...request,
      worktreeId: request.worktreeId ?? null,
      preparation: request.preparation ?? null,
    };
  }

  private async requireProject(projectId: string) {
    const project = await this.deps.project(projectId);
    if (project === null) throw new AtlasError('PROJECT_NOT_FOUND');
    if (!project.available) throw invalid('projectId', 'The project folder is not available.');
    return project;
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private now(): string {
    return this.deps.clock.now().toISOString();
  }
}

function invalid(field: string, message: string): AtlasError {
  return new AtlasError('VALIDATION_FAILED', message, { issues: [{ field, message }] });
}

/** Requests stored before 0.52.0 have no worktree fields; the pending choice stays inside. */
function publicRequest(request: StoredTeamRequest): Omit<TeamRequest, 'teamStatus'> {
  const { pendingExecution: _pending, ...rest } = request;
  return { ...rest, worktreeId: rest.worktreeId ?? null, preparation: rest.preparation ?? null };
}
