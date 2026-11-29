import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BackgroundJob,
  ContextTask,
  CreateNotificationInput,
  ExecuteTaskInput,
  TaskExecution,
  TeamExecution,
  UsageOverview,
} from '@atlas/contracts';
import type { ResolvedTarget, SharedContextService, TeamExecutionStore } from '@atlas/context';
import { AtlasError, noopLogger } from '@atlas/shared';
import { TEAM_ATTENTION_INTERVAL_MS, TeamExecutionService } from '../src/team-executions.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PROJECT = id(900);
const TASK = id(800);
/** A second open task of the project, for teams side by side (PLAN-067). */
const OTHER_TASK = id(801);
const WORKTREE = id(900);
const TARGET = { projectId: PROJECT };

class MemoryStore implements TeamExecutionStore {
  readonly rows = new Map<string, TeamExecution>();
  async insert(execution: TeamExecution) {
    this.rows.set(execution.id, structuredClone(execution));
  }
  async update(execution: TeamExecution) {
    this.rows.set(execution.id, structuredClone(execution));
  }
  async get(executionId: string) {
    return structuredClone(this.rows.get(executionId) ?? null);
  }
  async findByRequestId(requestId: string) {
    return [...this.rows.values()].find((row) => row.requestId === requestId) ?? null;
  }
  async listForTask(taskId: string) {
    return [...this.rows.values()].filter((row) => row.taskId === taskId).reverse();
  }
  async listForProject(projectId: string) {
    return [...this.rows.values()].filter((row) => row.projectId === projectId).reverse();
  }
  async listActive() {
    return [...this.rows.values()].filter((row) =>
      ['RUNNING', 'PAUSED', 'CHECKING'].includes(row.status),
    );
  }
}

interface Options {
  objective?: string;
  untracked?: boolean;
  launchFails?: boolean;
  claude?: 'wrapped' | 'missing';
  preflightProfiles?: boolean;
  preflightFails?: 'authorization' | null;
  activeRun?: boolean;
  /** Members of this provider cannot start (SDD-028: the rest of the wave still starts). */
  failProvider?: 'claude' | 'codex';
  /** Members of this provider run without the wrapper. */
  untrackedProvider?: 'claude' | 'codex';
  /** Reads the time from `Date.now()`, for tests that use Vitest fake timers (SDD-028 B). */
  systemClock?: boolean;
}

/** A run of the task started outside the team, e.g. by hand while the team was paused. */
const OUTSIDE_RUN = { id: 'outside-run', taskId: TASK } as TaskExecution;

function harness(options: Options = {}) {
  let next = 0;
  const store = new MemoryStore();
  const runs: (ExecuteTaskInput & { id: string })[] = [];
  const cancelled: string[] = [];
  const reviewed: string[] = [];
  const notifications: CreateNotificationInput[] = [];
  const jobs: { input: unknown }[] = [];
  const groups: string[] = [];
  const runOptions: { groupId?: string; directory?: string }[] = [];
  /**
   * Runs of the task still active, as the Task Execution Hub sees them: a new run is refused
   * while any of them is not allowed by the caller, as `TaskExecutionService.start` does.
   */
  const activeRuns = new Map<string, TaskExecution>();
  const evidenceDirectories: string[] = [];
  /** Terminal output and review times (SDD-028 attention), by terminal id. */
  const lastOutput = new Map<string, Date>();
  const reviewedTerminals = new Map<string, Date>();
  const settings = new Map<string, string>();
  const clock = { time: Date.UTC(2026, 9, 27, 12, 0, 0) };
  const currentTime = () => (options.systemClock ? Date.now() : clock.time);
  const task: ContextTask = {
    id: TASK,
    projectId: PROJECT,
    workspacePath: null,
    title: 'Login',
    objective: options.objective ?? 'Fix the wrong label.',
    status: 'open',
    baseCommit: null,
    baseBranch: null,
    budgetTokens: null,
    createdAt: 'x',
    updatedAt: 'x',
  };
  const target = {
    owner: { projectId: PROJECT, workspacePath: null },
    directory: '/work/app',
    label: 'App',
  } as unknown as ResolvedTarget;
  const context = {
    getTask: async (_target: ResolvedTarget, taskId: string) => {
      if (taskId !== TASK && taskId !== OTHER_TASK) throw new AtlasError('SESSION_TASK_NOT_FOUND');
      return { ...task, id: taskId };
    },
    list: async () => [],
    listDecisions: async () => [],
    sessionEvidence: async (evidenceTarget: ResolvedTarget, sessionId: string) => (
      evidenceDirectories.push(evidenceTarget.directory),
      {
        commits: [{ hash: `c-${sessionId}`, subject: 'work' }],
        changedFiles: [`src/${sessionId}.ts`],
        head: 'h',
      }
    ),
  } as unknown as SharedContextService;
  const run = (input: ExecuteTaskInput): TaskExecution => {
    const runId = id(100 + ++next);
    return {
      id: runId,
      requestId: input.requestId,
      taskId: TASK,
      projectId: PROJECT,
      workspacePath: null,
      mode: 'new-terminal',
      provider: input.provider,
      profileId: input.profileId ?? null,
      profileName: null,
      terminalId: id(300 + next),
      terminalTitle: 't',
      aiSessionId: `s${next}`,
      runRef: null,
      status:
        options.untracked || options.untrackedProvider === input.provider
          ? 'UNTRACKED'
          : 'LAUNCHING',
      exitCode: null,
      endReason: null,
      createdAt: new Date(currentTime()).toISOString(),
      startedAt: null,
      endedAt: null,
      cancelRequestedAt: null,
      reviewedAt: null,
    };
  };
  const overview: UsageOverview = {
    generatedAt: 'x',
    settings: { refreshMinutes: 10, retentionDays: 90 },
    profiles: [
      {
        profile: {
          id: id(50),
          providerId: 'claude',
          displayName: 'work',
          hidden: false,
          status: 'CONNECTED',
          plan: 'max',
        },
        windows: [{ state: 'current', usedPercent: 42 }],
      },
    ],
  } as unknown as UsageOverview;
  const service = new TeamExecutionService({
    store,
    context,
    resolveContextTarget: async () => target,
    runs: {
      execute: async (input, runOption) => {
        runOptions.push(runOption);
        if (options.launchFails || options.failProvider === input.provider) {
          throw new AtlasError('TASK_EXECUTION_PROVIDER_UNAVAILABLE');
        }
        for (const active of activeRuns.values()) {
          if (!(runOption.allowActive?.(active) ?? false)) {
            throw new AtlasError('TASK_EXECUTION_ACTIVE');
          }
        }
        const created = run(input);
        runs.push({ ...input, id: created.id });
        activeRuns.set(created.id, created);
        return created;
      },
      cancel: async (_target, runId) => {
        cancelled.push(runId);
        return {} as TaskExecution;
      },
      review: async (_target, runId) => {
        reviewed.push(runId);
        return {} as TaskExecution;
      },
      activeForTask: async () => (options.activeRun ? ({} as TaskExecution) : null),
    },
    wrapperStatus: async () => ({ claude: options.claude ?? 'wrapped', codex: 'wrapped' }),
    worktrees: {
      workingDirectory: async (worktreeId) => {
        if (worktreeId !== WORKTREE) throw new AtlasError('VALIDATION_FAILED', 'Unknown worktree.');
        return '/trees/app';
      },
      branch: async () => 'atlas/team/login-1',
    },
    usage: async () => overview,
    preflight: {
      openProject: async () => ({ id: 'ws1' }) as never,
      workspace: async () =>
        ({
          config: {
            checks: [],
            profiles: options.preflightProfiles ? [{ id: 'quick', name: 'Quick' }] : [],
          },
        }) as never,
      plan: async () =>
        ({
          checks: [
            {
              checkId: 'lint',
              name: 'Lint',
              method: 'command',
              reference: 'x',
              digest: 'a'.repeat(64),
              authorization: 'FIRST_RUN',
              warnings: [],
            },
          ],
          disabled: [],
        }) as never,
    },
    jobs: {
      create: async (input) => {
        if (options.preflightFails === 'authorization') {
          throw new AtlasError('PREFLIGHT_AUTHORIZATION_REQUIRED');
        }
        jobs.push({ input });
        return { id: id(700) } as BackgroundJob;
      },
      cancel: async () => undefined,
    },
    terminalGroups: {
      create: async (name) => {
        groups.push(name);
        return id(400);
      },
      exists: async () => true,
    },
    terminals: {
      lastOutputAt: (terminalId) => lastOutput.get(terminalId) ?? null,
      reviewedAt: (terminalId) => reviewedTerminals.get(terminalId) ?? null,
    },
    settings: {
      get: async (key) => settings.get(key) ?? null,
      set: async (key, value) => {
        settings.set(key, value);
      },
    },
    publishNotification: async (input) => {
      notifications.push(input);
    },
    onChange: () => undefined,
    generateId: () => id(++next),
    now: () => new Date(currentTime()),
    logger: noopLogger,
  });
  const latest = async () => (await store.listForTask(TASK))[0]!;
  /** The tracker's settle hook for the last run started. */
  const settle = async (status: TaskExecution['status'], exitCode: number | null = 0) => {
    const last = runs.at(-1)!;
    activeRuns.delete(last.id);
    const created = run(last);
    await service.stageSettled({
      ...created,
      id: last.id,
      aiSessionId: `s-${last.id.slice(-3)}`,
      status,
      exitCode,
      endedAt: 'y',
    });
  };
  /** The tracker's settle hook for a given run (members of a wave end in any order). */
  const settleRun = async (
    runId: string,
    status: TaskExecution['status'],
    exitCode: number | null = 0,
  ) => {
    const started = runs.find((item) => item.id === runId)!;
    activeRuns.delete(runId);
    await service.stageSettled({
      ...run(started),
      id: runId,
      aiSessionId: `s-${runId.slice(-3)}`,
      status,
      exitCode,
      endedAt: new Date(currentTime()).toISOString(),
    });
  };
  const advanceMinutes = (minutes: number) => {
    clock.time += minutes * 60_000;
  };
  return {
    activeRuns,
    settleRun,
    advanceMinutes,
    lastOutput,
    reviewedTerminals,
    settings,
    service,
    store,
    runs,
    cancelled,
    reviewed,
    notifications,
    jobs,
    groups,
    runOptions,
    evidenceDirectories,
    latest,
    settle,
  };
}

const approve = (
  service: TeamExecutionService,
  stages: {
    role: string;
    provider: 'claude' | 'codex';
    profileId?: string;
    brief?: string;
    wave?: number;
  }[],
  extra: Record<string, unknown> = {},
) =>
  service.approve({
    requestId: id(1),
    target: TARGET,
    taskId: TASK,
    stages: stages as never,
    ...extra,
  });

describe('TeamExecutionService proposal (SDD-026 Task 02 Milestone A)', () => {
  it('proposes one engineer for a simple task, with providers and subscription use', async () => {
    const { service } = harness();
    const proposal = await service.proposal(TARGET, TASK);
    expect(proposal.assessment.complexity).toBe('simple');
    expect(proposal.stages.map((stage) => [stage.role, stage.provider, stage.profileId])).toEqual([
      ['executor', 'claude', id(50)],
    ]);
    expect(proposal.profiles[0]).toMatchObject({ usedPercent: 42, limited: false });
    expect(proposal.preflight).toBeNull();
    expect(proposal.estimate).toBeNull();
  });

  it('proposes several roles for a complex task and offers Preflight with its checks', async () => {
    const { service } = harness({
      objective:
        'Add JWT authentication to the API and a React login form.\n- a\n- b\n- c\n- tests d',
      preflightProfiles: true,
    });
    const proposal = await service.proposal(TARGET, TASK);
    expect(proposal.stages.map((stage) => stage.role)).toEqual([
      'architect',
      'backend',
      'frontend',
      'security',
      'qa',
    ]);
    expect(proposal.preflight?.profiles[0]?.checks[0]).toMatchObject({
      checkId: 'lint',
      authorization: 'FIRST_RUN',
    });
  });

  it('proposes an alternative when the preferred provider is not installed', async () => {
    const { service } = harness({ claude: 'missing' });
    const [stage] = (await service.proposal(TARGET, TASK)).stages;
    expect(stage).toMatchObject({ provider: 'codex' });
    expect(stage?.substitution).toMatch(/not available/);
  });
});

describe('TeamExecutionService approval and execution (Milestones B and C)', () => {
  it('runs nothing before approval, then starts the first member with its role', async () => {
    const { service, runs } = harness();
    await service.proposal(TARGET, TASK);
    expect(runs).toHaveLength(0);
    const team = await approve(service, [{ role: 'executor', provider: 'claude' }]);
    expect(team).toMatchObject({ status: 'RUNNING', currentStage: 0 });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ mode: 'new-terminal', agentRole: 'developer' });
    expect(runs[0]?.objective).toContain('You are the Engineer of an ATLAS team');
    expect(service.isStage(runs[0]!.id)).toBe(true);
  });

  it('gives a member the assignment an AI Team leader wrote for it (PLAN-066)', async () => {
    const { service, runs } = harness();
    const team = await approve(service, [
      {
        role: 'backend',
        provider: 'claude',
        brief: 'Implement the store.\nTask 1: Store it',
      } as never,
    ]);
    expect(team.stages[0]).toMatchObject({ brief: 'Implement the store.\nTask 1: Store it' });
    expect(runs[0]?.objective).toContain('Your assignment from the team leader:');
    expect(runs[0]?.objective).toContain('Task 1: Store it');
    expect(runs[0]?.objective).not.toContain('Your responsibility:');
  });

  it('opens every member in one terminal group named after the task', async () => {
    const { service, groups, runOptions, settle, latest } = harness();
    await approve(service, [
      { role: 'backend', provider: 'claude' },
      { role: 'frontend', provider: 'claude' },
    ]);
    await settle('REVIEW_REQUIRED');
    expect(groups).toEqual(['ATLAS · Login']);
    expect(runOptions).toEqual([
      { groupId: id(400), allowActive: expect.any(Function) },
      { groupId: id(400), allowActive: expect.any(Function) },
    ]);
    expect((await latest()).terminalGroupId).toBe(id(400));
  });

  it('returns the same team for a repeated approval and blocks a second one', async () => {
    const { service, runs } = harness();
    const first = await approve(service, [{ role: 'executor', provider: 'claude' }]);
    expect((await approve(service, [{ role: 'qa', provider: 'codex' }])).id).toBe(first.id);
    expect(runs).toHaveLength(1);
    await expect(
      service.approve({
        requestId: id(2),
        target: TARGET,
        taskId: TASK,
        stages: [{ role: 'executor', provider: 'claude' }],
      }),
    ).rejects.toMatchObject({ code: 'TEAM_EXECUTION_ACTIVE' });
    const busy = harness({ activeRun: true });
    await expect(
      approve(busy.service, [{ role: 'executor', provider: 'claude' }]),
    ).rejects.toMatchObject({
      code: 'TEAM_EXECUTION_ACTIVE',
    });
  });

  it('runs members in the team worktree and reads their evidence there (PLAN-067)', async () => {
    const { service, runOptions, settle, latest, evidenceDirectories } = harness();
    const team = await approve(service, [{ role: 'executor', provider: 'claude' }], {
      worktreeId: WORKTREE,
    });
    expect(team.worktree).toEqual({
      id: WORKTREE,
      path: '/trees/app',
      branch: 'atlas/team/login-1',
    });
    expect(runOptions[0]).toMatchObject({ directory: '/trees/app' });
    await settle('REVIEW_REQUIRED');
    expect((await latest()).status).toBe('REVIEW_REQUIRED');
    expect(evidenceDirectories.length).toBeGreaterThan(0);
    expect(new Set(evidenceDirectories)).toEqual(new Set(['/trees/app']));
    await expect(
      approve(service, [{ role: 'executor', provider: 'claude' }], {
        requestId: id(3),
        worktreeId: id(999),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('lets teams work side by side only when they have worktrees (PLAN-067 Q4)', async () => {
    const { service } = harness();
    await approve(service, [{ role: 'executor', provider: 'claude' }]);
    const second = {
      requestId: id(2),
      target: TARGET,
      taskId: OTHER_TASK,
      stages: [{ role: 'executor' as const, provider: 'claude' as const }],
    };
    await expect(service.approve(second)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining('Run this team in a worktree'),
    });
    expect((await service.approve({ ...second, worktreeId: WORKTREE })).worktree?.id).toBe(
      WORKTREE,
    );
  });

  it('refuses uninstalled providers, unknown accounts and duplicate roles', async () => {
    const { service } = harness({ claude: 'missing' });
    await expect(
      approve(service, [{ role: 'executor', provider: 'claude' }]),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(
      approve(service, [{ role: 'executor', provider: 'codex', profileId: id(50) }]),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      approve(service, [
        { role: 'qa', provider: 'codex' },
        { role: 'qa', provider: 'codex' },
      ]),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('advances automatically, hands off Git evidence and asks for review at the end', async () => {
    const { service, runs, latest, settle, notifications } = harness();
    await approve(service, [
      { role: 'backend', provider: 'claude', profileId: id(50) },
      { role: 'frontend', provider: 'codex' },
    ]);
    await settle('REVIEW_REQUIRED');
    expect(runs).toHaveLength(2);
    expect(runs[1]?.objective).toContain('Handoff from the earlier members (from Git):');
    expect(runs[1]?.objective).toContain(`src/s-${runs[0]!.id.slice(-3)}.ts`);
    await settle('REVIEW_REQUIRED');
    const done = await latest();
    expect(done.status).toBe('REVIEW_REQUIRED');
    expect(done.stages.map((stage) => stage.status)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    expect(done.summary?.changedFiles.length).toBeGreaterThan(0);
    expect(done.summary?.usage).toEqual([
      { profileId: id(50), profileName: 'work', provider: 'claude', usedPercent: 42 },
    ]);
    expect(notifications.map((item) => item.title)).toEqual([
      'ATLAS team finished: review required',
    ]);
  });

  it('pauses between members in manual mode, and skips on request', async () => {
    const { service, runs, latest, settle } = harness();
    await approve(
      service,
      [
        { role: 'executor', provider: 'claude' },
        { role: 'qa', provider: 'claude' },
        { role: 'docs', provider: 'claude' },
      ],
      { advance: 'manual' },
    );
    await settle('REVIEW_REQUIRED');
    expect(await latest()).toMatchObject({
      status: 'PAUSED',
      pause: 'manual-advance',
      currentStage: 1,
    });
    expect(runs).toHaveLength(1);
    await service.continue(TARGET, (await latest()).id, 'next');
    expect(runs).toHaveLength(2);
    await settle('REVIEW_REQUIRED');
    await service.continue(TARGET, (await latest()).id, 'skip');
    const done = await latest();
    expect(done.status).toBe('REVIEW_REQUIRED');
    expect(done.stages.map((stage) => stage.status)).toEqual(['SUCCEEDED', 'SUCCEEDED', 'SKIPPED']);
  });

  it('pauses on a failed member and reruns it only when asked', async () => {
    const { service, runs, latest, settle, notifications } = harness();
    await approve(service, [
      { role: 'executor', provider: 'claude' },
      { role: 'qa', provider: 'claude' },
    ]);
    await settle('FAILED', 3);
    const paused = await latest();
    expect(paused).toMatchObject({
      status: 'PAUSED',
      pause: 'stage-failed',
      pauseDetail: 'Exit code 3.',
    });
    expect(runs).toHaveLength(1);
    expect(notifications.at(-1)?.title).toBe('ATLAS team needs your decision');
    await expect(service.continue(TARGET, paused.id, 'next')).resolves.toBeTruthy();
    // "next" on a failed member takes it as ended; retry is the explicit rerun.
    expect(runs).toHaveLength(2);
  });

  it('retries a failed member as a new run of the same stage', async () => {
    const { service, runs, latest, settle } = harness();
    await approve(service, [{ role: 'executor', provider: 'claude' }]);
    await settle('INTERRUPTED', null);
    expect((await latest()).pause).toBe('stage-interrupted');
    await service.continue(TARGET, (await latest()).id, 'retry');
    expect(runs).toHaveLength(2);
    expect((await latest()).stages[0]?.executionIds).toHaveLength(2);
  });

  it('pauses when a member cannot be tracked, and continues when the user confirms', async () => {
    const { service, latest } = harness({ untracked: true });
    await approve(service, [{ role: 'executor', provider: 'claude' }]);
    expect(await latest()).toMatchObject({ status: 'PAUSED', pause: 'stage-untracked' });
    await service.continue(TARGET, (await latest()).id, 'next');
    expect((await latest()).status).toBe('REVIEW_REQUIRED');
  });

  it('pauses when a member cannot start', async () => {
    const { service, latest } = harness({ launchFails: true });
    await approve(service, [{ role: 'executor', provider: 'claude' }]);
    const paused = await latest();
    expect(paused).toMatchObject({ status: 'PAUSED', pause: 'launch-failed' });
    expect(paused.pauseDetail).toMatch(/not installed/);
  });

  it('cancels the running member and the remaining ones', async () => {
    const { service, runs, cancelled, latest, settle } = harness();
    await approve(service, [
      { role: 'executor', provider: 'claude' },
      { role: 'qa', provider: 'claude' },
    ]);
    const cancelledTeam = await service.cancel(TARGET, (await latest()).id);
    expect(cancelled).toEqual([runs[0]!.id]);
    expect(cancelledTeam.stages.map((stage) => stage.status)).toEqual(['RUNNING', 'CANCELLED']);
    await settle('CANCELLED', null);
    expect((await latest()).stages[0]?.status).toBe('CANCELLED');
    expect(runs).toHaveLength(1);
    await expect(service.cancel(TARGET, cancelledTeam.id)).rejects.toMatchObject({
      code: 'TEAM_EXECUTION_INVALID_STATE',
    });
  });

  it('runs the approved Preflight with the authorized digests, then asks for review', async () => {
    const { service, jobs, latest, settle } = harness({ preflightProfiles: true });
    const authorizations = [{ checkId: 'lint', digest: 'a'.repeat(64) }];
    await approve(service, [{ role: 'executor', provider: 'claude' }], {
      preflight: { workspaceId: 'ws1', profileId: 'quick', authorizations },
    });
    await settle('REVIEW_REQUIRED');
    expect(await latest()).toMatchObject({ status: 'CHECKING', preflight: { result: 'running' } });
    expect(jobs[0]?.input).toMatchObject({
      type: 'PREFLIGHT',
      selection: { workspaceId: 'ws1', profileId: 'quick', authorizations },
    });
    await service.preflightFinished({ id: id(700), status: 'FAILED' } as BackgroundJob);
    expect(await latest()).toMatchObject({
      status: 'REVIEW_REQUIRED',
      preflight: { result: 'failed' },
    });
  });

  it('reports a Preflight that needs a new authorization and refuses another project', async () => {
    const { service, latest, settle } = harness({
      preflightProfiles: true,
      preflightFails: 'authorization',
    });
    await expect(
      approve(service, [{ role: 'executor', provider: 'claude' }], {
        preflight: { workspaceId: 'other', profileId: 'quick', authorizations: [] },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await approve(service, [{ role: 'executor', provider: 'claude' }], {
      preflight: { workspaceId: 'ws1', profileId: 'quick', authorizations: [] },
    });
    await settle('REVIEW_REQUIRED');
    expect((await latest()).preflight?.result).toBe('needs-authorization');
  });

  it('pauses active teams after a restart without rerunning anything', async () => {
    const { service, runs, latest } = harness();
    await approve(service, [{ role: 'executor', provider: 'claude' }]);
    await service.recover();
    expect(await latest()).toMatchObject({ status: 'PAUSED', pause: 'engine-restart' });
    expect((await latest()).stages[0]?.status).toBe('INTERRUPTED');
    expect(runs).toHaveLength(1);
  });

  it('records the review of a finished team and of its members, never completing the task', async () => {
    const { service, reviewed, latest, settle, runs } = harness();
    await approve(service, [{ role: 'executor', provider: 'claude' }]);
    await expect(service.review(TARGET, (await latest()).id)).rejects.toMatchObject({
      code: 'TEAM_EXECUTION_INVALID_STATE',
    });
    await settle('REVIEW_REQUIRED');
    const done = await service.review(TARGET, (await latest()).id);
    expect(done.reviewedAt).not.toBeNull();
    expect(reviewed).toEqual([runs[0]!.id]);
  });
});

const WAVE: { role: string; provider: 'claude' | 'codex'; brief?: string; wave?: number }[] = [
  { role: 'backend', provider: 'claude', brief: 'Build the API.\nFiles: src/api.ts', wave: 1 },
  {
    role: 'frontend',
    provider: 'claude',
    brief: 'Build the screen.\nFiles: src/view.tsx',
    wave: 1,
  },
  { role: 'qa', provider: 'claude', brief: 'Test both.' },
];

describe('TeamExecutionService parallel waves (SDD-028 A)', () => {
  it('starts the members of a wave together and the next wave only when both ended', async () => {
    const { service, runs, latest, settleRun, runOptions } = harness();
    await approve(service, WAVE);
    expect(runs).toHaveLength(2);
    expect(runOptions.every((option) => option.groupId === id(400))).toBe(true);
    expect(await latest()).toMatchObject({
      status: 'RUNNING',
      currentStage: 0,
      runningStages: [0, 1],
    });
    // Each member knows who works alongside it, and receives no handoff from its sibling.
    expect(runs[0]?.objective).toContain('Frontend Engineer: src/view.tsx');
    expect(runs[1]?.objective).toContain('Backend Engineer: src/api.ts');
    expect(runs[1]?.objective).not.toContain('Handoff from the earlier members');
    await settleRun(runs[0]!.id, 'REVIEW_REQUIRED');
    expect(runs).toHaveLength(2);
    expect((await latest()).status).toBe('RUNNING');
    await settleRun(runs[1]!.id, 'REVIEW_REQUIRED');
    expect(runs).toHaveLength(3);
    expect(await latest()).toMatchObject({ currentStage: 2, runningStages: [2] });
    expect(runs[2]?.objective).toContain('Handoff from the earlier members (from Git):');
  });

  it('keeps siblings running when a member fails, then pauses once naming the member', async () => {
    const { service, runs, latest, settleRun, notifications } = harness();
    await approve(service, WAVE);
    await settleRun(runs[0]!.id, 'FAILED', 3);
    expect((await latest()).status).toBe('RUNNING');
    expect(notifications).toHaveLength(0);
    await settleRun(runs[1]!.id, 'REVIEW_REQUIRED');
    expect(await latest()).toMatchObject({
      status: 'PAUSED',
      pause: 'stage-failed',
      pauseDetail: 'Exit code 3.',
    });
    expect(runs).toHaveLength(2);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.message).toContain('(Backend Engineer)');
    expect(notifications[0]?.action).toMatchObject({
      type: 'task-execution',
      executionId: runs[0]!.id,
      terminalId: (await latest()).stages[0]!.terminalId,
    });
  });

  it('counts the members that need a decision when several failed', async () => {
    const { service, runs, latest, settleRun } = harness();
    await approve(service, WAVE);
    await settleRun(runs[0]!.id, 'FAILED', 1);
    await settleRun(runs[1]!.id, 'INTERRUPTED', null);
    expect((await latest()).pauseDetail).toBe('Exit code 1. 2 members need a decision.');
  });

  it('retries and skips one member by index, also while the team runs', async () => {
    const { service, runs, cancelled, latest, settleRun } = harness();
    const team = await approve(service, WAVE);
    await settleRun(runs[0]!.id, 'FAILED', 1);
    // A running member cannot be retried; a failed one can, while its sibling runs.
    await expect(service.continue(TARGET, team.id, 'retry', 1)).rejects.toMatchObject({
      code: 'TEAM_EXECUTION_INVALID_STATE',
    });
    await service.continue(TARGET, team.id, 'retry', 0);
    expect(runs).toHaveLength(3);
    expect((await latest()).stages[0]).toMatchObject({ status: 'RUNNING' });
    expect((await latest()).stages[0]?.executionIds).toHaveLength(2);
    // Skipping a running member stops it first; its late end is ignored.
    await service.continue(TARGET, team.id, 'skip', 1);
    expect(cancelled).toEqual([runs[1]!.id]);
    await settleRun(runs[1]!.id, 'CANCELLED', null);
    expect((await latest()).stages[1]?.status).toBe('SKIPPED');
    await settleRun(runs[2]!.id, 'REVIEW_REQUIRED');
    expect((await latest()).runningStages).toEqual([2]);
  });

  it('refuses an index outside the current wave or the stages', async () => {
    const { service, latest } = harness();
    const team = await approve(service, WAVE);
    await expect(service.continue(TARGET, team.id, 'skip', 2)).rejects.toMatchObject({
      code: 'TEAM_EXECUTION_INVALID_STATE',
    });
    await expect(service.continue(TARGET, team.id, 'skip', 6)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(service.continue(TARGET, team.id, 'skip', -1)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect((await latest()).stages.map((stage) => stage.status)).toEqual([
      'RUNNING',
      'RUNNING',
      'PENDING',
    ]);
  });

  it('takes an untracked member as finished by index once its sibling ended', async () => {
    const { service, runs, latest, settleRun } = harness({ untrackedProvider: 'codex' });
    const team = await approve(service, [
      { role: 'backend', provider: 'claude', wave: 1 },
      { role: 'frontend', provider: 'codex', wave: 1 },
      { role: 'qa', provider: 'claude' },
    ]);
    expect((await latest()).status).toBe('RUNNING');
    await settleRun(runs[0]!.id, 'REVIEW_REQUIRED');
    expect(await latest()).toMatchObject({ status: 'PAUSED', pause: 'stage-untracked' });
    await service.continue(TARGET, team.id, 'next', 1);
    const advanced = await latest();
    expect(advanced.stages[1]).toMatchObject({ status: 'UNTRACKED' });
    expect(advanced.stages[1]?.acceptedAt).not.toBeNull();
    expect(advanced.runningStages).toEqual([2]);
    expect(runs).toHaveLength(3);
  });

  it('starts the rest of a wave when one member cannot start', async () => {
    const { service, runs, latest, settleRun } = harness({ failProvider: 'codex' });
    await approve(service, [
      { role: 'backend', provider: 'codex', wave: 1 },
      { role: 'frontend', provider: 'claude', wave: 1 },
    ]);
    expect(runs).toHaveLength(1);
    expect((await latest()).stages[0]).toMatchObject({ status: 'FAILED' });
    expect((await latest()).status).toBe('RUNNING');
    await settleRun(runs[0]!.id, 'REVIEW_REQUIRED');
    const paused = await latest();
    expect(paused).toMatchObject({ status: 'PAUSED', pause: 'launch-failed' });
    expect(paused.pauseDetail).toMatch(/not installed/);
  });

  it('cancels every running member and interrupts all of them after a restart', async () => {
    const first = harness();
    const team = await approve(first.service, WAVE);
    const cancelledTeam = await first.service.cancel(TARGET, team.id);
    expect(first.cancelled).toEqual(first.runs.map((run) => run.id));
    expect(cancelledTeam.stages.map((stage) => stage.status)).toEqual([
      'RUNNING',
      'RUNNING',
      'CANCELLED',
    ]);
    const second = harness();
    await approve(second.service, WAVE);
    await second.service.recover();
    expect(await second.latest()).toMatchObject({ status: 'PAUSED', pause: 'engine-restart' });
    expect((await second.latest()).stages.map((stage) => stage.status)).toEqual([
      'INTERRUPTED',
      'INTERRUPTED',
      'PENDING',
    ]);
    expect(second.notifications).toHaveLength(0);
  });

  it('pauses between waves in manual mode and starts the whole next wave on next', async () => {
    const { service, runs, latest, settleRun } = harness();
    const team = await approve(
      service,
      [
        { role: 'architect', provider: 'claude' },
        { role: 'backend', provider: 'claude', wave: 2 },
        { role: 'frontend', provider: 'claude', wave: 2 },
      ],
      { advance: 'manual' },
    );
    await settleRun(runs[0]!.id, 'REVIEW_REQUIRED');
    expect(await latest()).toMatchObject({
      status: 'PAUSED',
      pause: 'manual-advance',
      currentStage: 1,
      runningStages: [1, 2],
    });
    await service.continue(TARGET, team.id, 'next');
    expect(runs).toHaveLength(3);
    expect((await latest()).status).toBe('RUNNING');
  });

  it('refuses waves out of order and members of one wave that name the same files', async () => {
    const { service } = harness();
    await expect(
      approve(service, [
        { role: 'backend', provider: 'claude', wave: 1 },
        { role: 'qa', provider: 'claude' },
        { role: 'frontend', provider: 'claude', wave: 1 },
      ]),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      approve(service, [
        { role: 'backend', provider: 'claude', brief: 'Files: src/app.ts', wave: 1 },
        { role: 'frontend', provider: 'claude', brief: 'Files: src/app.ts, src/b.ts', wave: 1 },
      ]),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining('name the same files'),
    });
    // Files both members only read, named in the prose, do not keep them apart.
    await expect(
      approve(service, [
        {
          role: 'backend',
          provider: 'claude',
          brief: 'Read src/types.ts.\nFiles: src/a.ts',
          wave: 1,
        },
        {
          role: 'frontend',
          provider: 'claude',
          brief: 'Read src/types.ts.\nFiles: src/b.tsx',
          wave: 1,
        },
      ]),
    ).resolves.toMatchObject({ runningStages: [0, 1] });
  });

  it('continues a team stored before waves exactly as before', async () => {
    const { service, store, runs, latest } = harness();
    const team = await approve(
      service,
      [
        { role: 'executor', provider: 'claude' },
        { role: 'qa', provider: 'claude' },
      ],
      { advance: 'manual' },
    );
    // A row of 0.56.0: no wave, runningStages, seenAt, attention or acceptedAt.
    const legacy = structuredClone(store.rows.get(team.id)!);
    delete legacy.runningStages;
    legacy.status = 'PAUSED';
    legacy.pause = 'manual-advance';
    legacy.currentStage = 1;
    legacy.stages = legacy.stages.map((stage, index) => {
      const copy = { ...stage, status: index === 0 ? ('SUCCEEDED' as const) : stage.status };
      delete copy.wave;
      delete copy.attention;
      delete copy.launchError;
      delete copy.acceptedAt;
      return copy;
    });
    store.rows.set(team.id, legacy);
    await service.continue(TARGET, team.id, 'next');
    expect(runs).toHaveLength(2);
    expect(await latest()).toMatchObject({ status: 'RUNNING', runningStages: [1] });
  });

  it('lists active teams of every project for the Agents console', async () => {
    const { service, store } = harness();
    const team = await approve(service, WAVE);
    store.rows.set('other', {
      ...structuredClone(team),
      id: 'other',
      projectId: id(901),
      status: 'PAUSED',
    });
    store.rows.set('done', { ...structuredClone(team), id: 'done', status: 'REVIEW_REQUIRED' });
    expect((await service.active()).map((item) => item.id)).toEqual([team.id, 'other']);
  });
});

describe('TeamExecutionService attention (SDD-028 B)', () => {
  it('flags a quiet member after N minutes and notifies once per episode', async () => {
    const { service, latest, notifications, advanceMinutes, lastOutput } = harness();
    const team = await approve(service, WAVE);
    const [backend, frontend] = team.stages.map((stage) => stage.terminalId!);
    advanceMinutes(4);
    await service.checkAttention();
    expect((await latest()).stages[0]?.attention ?? null).toBeNull();
    // The backend printed something a minute ago; the frontend printed nothing.
    lastOutput.set(backend!, new Date(Date.UTC(2026, 9, 27, 12, 4, 0)));
    advanceMinutes(1);
    await service.checkAttention();
    const flagged = await latest();
    expect(flagged.stages[0]?.attention ?? null).toBeNull();
    expect(flagged.stages[1]?.attention).toMatchObject({ reason: 'quiet' });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      type: 'ACTION_REQUIRED',
      category: 'AGENT',
      title: 'An agent needs your attention',
      message: 'The Frontend Engineer of “Login” has printed nothing for 5 minutes.',
      action: { type: 'agents-console', teamExecutionId: team.id, stageIndex: 1 },
      dedupeKey: `team-attention:${team.id}:1:1`,
    });
    // The frontend stays quiet: no second notification; the backend keeps printing.
    advanceMinutes(5);
    lastOutput.set(backend!, new Date(Date.UTC(2026, 9, 27, 12, 9, 0)));
    await service.checkAttention();
    expect(notifications).toHaveLength(1);
    // New output ends the episode.
    lastOutput.set(frontend!, new Date(Date.UTC(2026, 9, 27, 12, 10, 0)));
    await service.checkAttention();
    expect((await latest()).stages[1]?.attention ?? null).toBeNull();
  });

  it('flags an ended member not opened, and clears it when opened or reviewed', async () => {
    const { service, runs, latest, notifications, advanceMinutes, settleRun, reviewedTerminals } =
      harness();
    const team = await approve(service, WAVE);
    await settleRun(runs[0]!.id, 'REVIEW_REQUIRED');
    advanceMinutes(5);
    await service.checkAttention();
    expect((await latest()).stages[0]?.attention).toMatchObject({ reason: 'unseen' });
    expect(notifications.map((item) => item.message)).toContain(
      'The Backend Engineer of “Login” ended 5 minutes ago and was not opened.',
    );
    await service.markSeen(TARGET, team.id, 0);
    expect((await latest()).stages[0]?.attention ?? null).toBeNull();
    advanceMinutes(10);
    await service.checkAttention();
    expect((await latest()).stages[0]?.attention ?? null).toBeNull();
    // A review of the terminal counts as having seen it.
    await settleRun(runs[1]!.id, 'FAILED', 1);
    expect((await latest()).status).toBe('PAUSED');
    reviewedTerminals.set(team.stages[1]!.terminalId!, new Date(Date.UTC(2026, 9, 27, 12, 16, 0)));
    advanceMinutes(10);
    await service.checkAttention();
    expect((await latest()).stages[1]?.attention ?? null).toBeNull();
  });

  it('does not notify for a paused team, and only for the current wave', async () => {
    const { service, runs, latest, notifications, advanceMinutes, settleRun } = harness();
    await approve(service, WAVE);
    await settleRun(runs[0]!.id, 'REVIEW_REQUIRED');
    await settleRun(runs[1]!.id, 'REVIEW_REQUIRED');
    // The QA wave runs now: the ended members of the first wave are never flagged.
    advanceMinutes(30);
    await service.checkAttention();
    const current = await latest();
    expect(current.stages[0]?.attention ?? null).toBeNull();
    expect(current.stages[2]?.attention).toMatchObject({ reason: 'quiet' });
    expect(notifications).toHaveLength(1);
    await settleRun(runs[2]!.id, 'FAILED', 2);
    const before = notifications.length;
    advanceMinutes(30);
    await service.checkAttention();
    expect((await latest()).stages[2]?.attention).toMatchObject({ reason: 'unseen' });
    expect(notifications).toHaveLength(before);
  });

  it('stores the attention minutes within bounds and reads bad values as the default', async () => {
    const { service, settings } = harness();
    expect(await service.preferences()).toEqual({ attentionMinutes: 5 });
    await expect(service.setPreferences({ attentionMinutes: 0 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(service.setPreferences({ attentionMinutes: 61 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(service.setPreferences({ attentionMinutes: 2.5 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(await service.setPreferences({ attentionMinutes: 1 })).toEqual({ attentionMinutes: 1 });
    expect(await service.preferences()).toEqual({ attentionMinutes: 1 });
    settings.set('team.preferences', '{"attentionMinutes":500}');
    expect(await service.preferences()).toEqual({ attentionMinutes: 5 });
    settings.set('team.preferences', 'not json');
    expect(await service.preferences()).toEqual({ attentionMinutes: 5 });
  });

  it('uses the stored attention minutes and refuses to mark an unknown stage', async () => {
    const { service, latest, notifications, advanceMinutes } = harness();
    await service.setPreferences({ attentionMinutes: 1 });
    const team = await approve(service, [{ role: 'executor', provider: 'claude' }]);
    advanceMinutes(1);
    await service.checkAttention();
    expect((await latest()).stages[0]?.attention).toMatchObject({ reason: 'quiet' });
    expect(notifications.at(-1)?.message).toContain('for 1 minute.');
    await expect(service.markSeen(TARGET, team.id, 3)).rejects.toMatchObject({
      code: 'TEAM_EXECUTION_INVALID_STATE',
    });
  });
});

describe('TeamExecutionService waves, more failure paths (SDD-028 A, QA)', () => {
  it('lets members of one team run the same task, never beside a run started outside it', async () => {
    const { service, runs, latest, settleRun, activeRuns } = harness();
    const team = await approve(service, WAVE);
    // Both members of the wave start although the first one's run is still active.
    expect(runs).toHaveLength(2);
    expect((await latest()).stages.map((stage) => stage.launchError ?? null)).toEqual([
      null,
      null,
      null,
    ]);
    await settleRun(runs[0]!.id, 'FAILED', 1);
    await settleRun(runs[1]!.id, 'REVIEW_REQUIRED');
    // The user ran the task by hand while the team was paused: the retry must not join it.
    activeRuns.set(OUTSIDE_RUN.id, OUTSIDE_RUN);
    await service.continue(TARGET, team.id, 'retry', 0);
    const blocked = await latest();
    expect(runs).toHaveLength(2);
    expect(blocked.stages[0]).toMatchObject({ status: 'FAILED' });
    expect(blocked.stages[0]?.launchError).toMatch(/already running/);
    expect(blocked).toMatchObject({ status: 'PAUSED', pause: 'launch-failed' });
    activeRuns.delete(OUTSIDE_RUN.id);
    await service.continue(TARGET, team.id, 'retry', 0);
    expect(runs).toHaveLength(3);
    expect((await latest()).stages[0]).toMatchObject({ status: 'RUNNING', launchError: null });
  });

  it('pauses at once with one notification when no member of a wave could start', async () => {
    const { service, runs, latest, notifications } = harness({ failProvider: 'codex' });
    await approve(service, [
      { role: 'backend', provider: 'codex', wave: 1 },
      { role: 'frontend', provider: 'codex', wave: 1 },
      { role: 'qa', provider: 'claude' },
    ]);
    expect(runs).toHaveLength(0);
    const paused = await latest();
    expect(paused).toMatchObject({ status: 'PAUSED', pause: 'launch-failed' });
    expect(paused.stages.map((stage) => stage.status)).toEqual(['FAILED', 'FAILED', 'PENDING']);
    expect(paused.stages[0]?.launchError).toBeTruthy();
    expect(notifications).toHaveLength(1);
  });

  it('retries a failed member of a paused wave and advances once it succeeds', async () => {
    const { service, runs, latest, settleRun, notifications } = harness();
    const team = await approve(service, WAVE);
    await settleRun(runs[0]!.id, 'FAILED', 2);
    await settleRun(runs[1]!.id, 'REVIEW_REQUIRED');
    expect((await latest()).status).toBe('PAUSED');
    const before = notifications.length;
    await service.continue(TARGET, team.id, 'retry', 0);
    const resumed = await latest();
    expect(resumed).toMatchObject({ status: 'RUNNING', pause: null, runningStages: [0, 1] });
    // The sibling that already succeeded is not started again.
    expect(resumed.stages[1]).toMatchObject({ status: 'SUCCEEDED' });
    expect(resumed.stages[1]?.executionIds).toHaveLength(1);
    expect(runs).toHaveLength(3);
    await settleRun(runs[2]!.id, 'REVIEW_REQUIRED');
    expect(await latest()).toMatchObject({ status: 'RUNNING', runningStages: [2] });
    expect(runs).toHaveLength(4);
    expect(notifications).toHaveLength(before);
  });

  it('skips a failed member of a paused wave by index and advances', async () => {
    const { service, runs, latest, settleRun, cancelled } = harness();
    const team = await approve(service, WAVE);
    await settleRun(runs[0]!.id, 'REVIEW_REQUIRED');
    await settleRun(runs[1]!.id, 'FAILED', 1);
    expect((await latest()).status).toBe('PAUSED');
    // A member that succeeded cannot be skipped.
    await expect(service.continue(TARGET, team.id, 'skip', 0)).rejects.toMatchObject({
      code: 'TEAM_EXECUTION_INVALID_STATE',
    });
    await service.continue(TARGET, team.id, 'skip', 1);
    expect(cancelled).toEqual([]);
    const advanced = await latest();
    expect(advanced.stages[1]?.status).toBe('SKIPPED');
    expect(advanced).toMatchObject({ status: 'RUNNING', runningStages: [2] });
  });

  it('refuses member actions once the team is no longer active', async () => {
    const { service, latest } = harness();
    const team = await approve(service, WAVE);
    await service.cancel(TARGET, team.id);
    for (const action of ['retry', 'skip', 'next'] as const) {
      await expect(service.continue(TARGET, team.id, action, 0)).rejects.toMatchObject({
        code: 'TEAM_EXECUTION_INVALID_STATE',
      });
    }
    expect((await latest()).status).toBe('CANCELLED');
  });

  it('after a restart interrupts the running member and keeps the untracked one', async () => {
    const { service, latest, notifications } = harness({ untrackedProvider: 'codex' });
    await approve(service, [
      { role: 'backend', provider: 'claude', wave: 1 },
      { role: 'frontend', provider: 'codex', wave: 1 },
    ]);
    expect((await latest()).status).toBe('RUNNING');
    await service.recover();
    const recovered = await latest();
    expect(recovered).toMatchObject({ status: 'PAUSED', pause: 'engine-restart' });
    expect(recovered.stages.map((stage) => stage.status)).toEqual(['INTERRUPTED', 'UNTRACKED']);
    expect(recovered.stages.every((stage) => (stage.attention ?? null) === null)).toBe(true);
    expect(notifications).toHaveLength(0);
  });
});

describe('TeamExecutionService attention with fake timers (SDD-028 B, QA)', () => {
  const START = new Date(Date.UTC(2026, 10, 28, 9, 0, 0));
  const MINUTE = 60_000;
  const attentionOf = async (latest: () => Promise<TeamExecution>, index: number) =>
    (await latest()).stages[index]?.attention ?? null;

  afterEach(() => {
    vi.useRealTimers();
  });

  it('flags a quiet member exactly at N minutes, never a second before', async () => {
    vi.useFakeTimers({ now: START });
    const { service, latest, notifications } = harness({ systemClock: true });
    await approve(service, [{ role: 'executor', provider: 'claude' }]);
    vi.advanceTimersByTime(5 * MINUTE - 1_000);
    await service.checkAttention();
    expect(await attentionOf(latest, 0)).toBeNull();
    expect(notifications).toHaveLength(0);
    vi.advanceTimersByTime(1_000);
    await service.checkAttention();
    expect(await attentionOf(latest, 0)).toMatchObject({
      reason: 'quiet',
      since: START.toISOString(),
      notifiedAt: new Date(START.getTime() + 5 * MINUTE).toISOString(),
    });
    expect(notifications).toHaveLength(1);
  });

  it('raises the flag on the first 30-second check after N and notifies once per episode', async () => {
    vi.useFakeTimers({ now: START });
    const { service, latest, notifications, lastOutput } = harness({ systemClock: true });
    const team = await approve(service, [{ role: 'executor', provider: 'claude' }]);
    // The Engine's timer, as wired in the Engine host.
    const timer = setInterval(() => void service.checkAttention(), TEAM_ATTENTION_INTERVAL_MS);
    try {
      await vi.advanceTimersByTimeAsync(4 * MINUTE + 30_000);
      expect(await attentionOf(latest, 0)).toBeNull();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await attentionOf(latest, 0)).toMatchObject({ reason: 'quiet' });
      expect(notifications).toHaveLength(1);
      // Many more checks while the member stays quiet: still one notification.
      await vi.advanceTimersByTimeAsync(20 * MINUTE);
      expect(notifications).toHaveLength(1);
      // New output ends the episode at the next check.
      lastOutput.set(team.stages[0]!.terminalId!, new Date());
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await attentionOf(latest, 0)).toBeNull();
      // Quiet again for N minutes: a new episode, notified once more.
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(await attentionOf(latest, 0)).toMatchObject({ reason: 'quiet' });
      expect(notifications).toHaveLength(2);
      expect(notifications.map((item) => item.dedupeKey)).toEqual([
        `team-attention:${team.id}:0:1`,
        `team-attention:${team.id}:0:1`,
      ]);
    } finally {
      clearInterval(timer);
    }
  });

  it('notifies each quiet member of a wave separately in the same check', async () => {
    vi.useFakeTimers({ now: START });
    const { service, latest, notifications } = harness({ systemClock: true });
    const team = await approve(service, WAVE);
    vi.advanceTimersByTime(5 * MINUTE);
    await service.checkAttention();
    expect(await attentionOf(latest, 0)).toMatchObject({ reason: 'quiet' });
    expect(await attentionOf(latest, 1)).toMatchObject({ reason: 'quiet' });
    expect(await attentionOf(latest, 2)).toBeNull();
    expect(notifications.map((item) => item.action)).toEqual([
      { type: 'agents-console', teamExecutionId: team.id, stageIndex: 0 },
      { type: 'agents-console', teamExecutionId: team.id, stageIndex: 1 },
    ]);
    expect(new Set(notifications.map((item) => item.dedupeKey)).size).toBe(2);
  });

  it('opening a member restarts its quiet time', async () => {
    vi.useFakeTimers({ now: START });
    const { service, latest, notifications } = harness({ systemClock: true });
    const team = await approve(service, [{ role: 'executor', provider: 'claude' }]);
    vi.advanceTimersByTime(4 * MINUTE);
    await service.markSeen(TARGET, team.id, 0);
    vi.advanceTimersByTime(4 * MINUTE);
    await service.checkAttention();
    expect(await attentionOf(latest, 0)).toBeNull();
    vi.advanceTimersByTime(MINUTE);
    await service.checkAttention();
    expect(await attentionOf(latest, 0)).toMatchObject({ reason: 'quiet' });
    expect(notifications).toHaveLength(1);
  });

  it('a retried member starts a new episode under a new dedupe key', async () => {
    vi.useFakeTimers({ now: START });
    const { service, runs, latest, notifications, settleRun } = harness({ systemClock: true });
    const team = await approve(service, [{ role: 'executor', provider: 'claude' }]);
    await settleRun(runs[0]!.id, 'FAILED', 1);
    const paused = notifications.length;
    // Paused: the member is flagged as not opened, but the pause already asked.
    vi.advanceTimersByTime(5 * MINUTE);
    await service.checkAttention();
    expect(await attentionOf(latest, 0)).toMatchObject({ reason: 'unseen', notifiedAt: null });
    expect(notifications).toHaveLength(paused);
    await service.continue(TARGET, team.id, 'retry', 0);
    expect(await attentionOf(latest, 0)).toBeNull();
    vi.advanceTimersByTime(5 * MINUTE);
    await service.checkAttention();
    expect(await attentionOf(latest, 0)).toMatchObject({ reason: 'quiet' });
    expect(notifications.at(-1)?.dedupeKey).toBe(`team-attention:${team.id}:0:2`);
    expect(notifications).toHaveLength(paused + 1);
  });

  it('never flags a cancelled team or a member taken as finished', async () => {
    vi.useFakeTimers({ now: START });
    const untracked = harness({ systemClock: true, untrackedProvider: 'codex' });
    const team = await approve(untracked.service, [
      { role: 'backend', provider: 'codex', wave: 1 },
      { role: 'frontend', provider: 'claude', wave: 1 },
      { role: 'qa', provider: 'claude' },
    ]);
    await untracked.service.continue(TARGET, team.id, 'next', 0);
    vi.advanceTimersByTime(30 * MINUTE);
    await untracked.service.checkAttention();
    expect(await attentionOf(untracked.latest, 0)).toBeNull();
    expect(await attentionOf(untracked.latest, 1)).toMatchObject({ reason: 'quiet' });

    const cancelled = harness({ systemClock: true });
    const other = await approve(cancelled.service, WAVE);
    await cancelled.service.cancel(TARGET, other.id);
    vi.advanceTimersByTime(30 * MINUTE);
    await cancelled.service.checkAttention();
    expect((await cancelled.latest()).stages.every((stage) => stage.attention == null)).toBe(true);
    expect(cancelled.notifications).toHaveLength(0);
  });
});
