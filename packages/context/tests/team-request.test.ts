import type {
  ApproveTeamPlanInput,
  TeamExecution,
  TeamLeaderPlan,
  UsageProfile,
} from '@atlas/contracts';
import {
  TEAM_LEADER_JSON_SCHEMA,
  TeamRequestService,
  agentStageBrief,
  buildTeamLeaderPrompt,
  keepAgents,
  parseTeamLeaderAnswer,
  relativeProjectPath,
  stageObjective,
  teamTaskObjective,
  type StoredTeamRequest,
  type TeamLeaderRunRequest,
  type TeamLeaderRunOutcome,
} from '@atlas/context';
import { noopLogger } from '@atlas/shared';
import { describe, expect, it, vi } from 'vitest';

const PROJECT = '00000000-0000-4000-8000-0000000000a1';
const PROFILE = '00000000-0000-4000-8000-0000000000b1';

function answer(overrides: Record<string, unknown> = {}) {
  return {
    summary: 'Add per-project notification preferences.',
    agents: [
      {
        role: 'architect',
        reason: 'The settings model changes.',
        brief: 'Design the preference model.',
        tasks: [
          {
            title: 'Design the model',
            objective: 'Define the stored shape.',
            acceptanceCriteria: ['A decision record exists'],
            files: ['docs/DECISIONS.md'],
          },
        ],
      },
      {
        role: 'backend',
        reason: 'The Engine stores preferences.',
        brief: 'Implement the store.',
        tasks: [
          {
            title: 'Store preferences',
            objective: 'Persist them per project.',
            acceptanceCriteria: [],
            files: ['packages/notifications/src/service.ts'],
          },
        ],
      },
      {
        role: 'qa',
        reason: 'Behaviour must be tested.',
        brief: 'Write the tests.',
        tasks: [
          {
            title: 'Test it',
            objective: 'Cover the store.',
            acceptanceCriteria: ['Tests pass'],
            files: [],
          },
        ],
      },
    ],
    risks: ['Existing preferences must keep working.'],
    questions: ['Should Quiet Mode be included?'],
    ...overrides,
  };
}

describe('AI Team leader answers (PLAN-066)', () => {
  it('turns a valid answer into a plan with stable agent keys', () => {
    const result = parseTeamLeaderAnswer(JSON.stringify(answer()));
    expect('plan' in result).toBe(true);
    const { plan } = result as { plan: TeamLeaderPlan };
    expect(plan.agents.map((agent) => [agent.key, agent.role])).toEqual([
      ['agent-1', 'architect'],
      ['agent-2', 'backend'],
      ['agent-3', 'qa'],
    ]);
    expect(plan.questions).toEqual(['Should Quiet Mode be included?']);
    expect(plan.warnings).toEqual([]);
  });

  it('removes unknown roles, joins repeated ones and drops unsafe paths with warnings', () => {
    const value = answer();
    value.agents.push(
      {
        ...value.agents[1]!,
        reason: 'more',
        tasks: [{ ...value.agents[1]!.tasks[0]!, title: 'More' }],
      },
      { role: 'product-owner', reason: 'x', brief: 'x', tasks: [] },
    );
    value.agents[0]!.tasks[0]!.files = [
      '../secrets',
      '/etc/passwd',
      'C:\\\\x',
      'ok/file.ts',
      'ok/file.ts',
    ];
    value.agents[0]!.tasks[0]!.title = 'Design\u202e the\u0007 model';
    const { plan } = parseTeamLeaderAnswer(value) as { plan: TeamLeaderPlan };
    expect(plan.agents.map((agent) => agent.role)).toEqual(['architect', 'backend', 'qa']);
    expect(plan.agents[1]!.tasks.map((task) => task.title)).toEqual(['Store preferences', 'More']);
    expect(plan.agents[0]!.tasks[0]!.files).toEqual(['ok/file.ts']);
    expect(plan.agents[0]!.tasks[0]!.title).toBe('Design the model');
    expect(plan.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('outside the project'),
        expect.stringContaining('were joined'),
        expect.stringContaining('unknown role'),
      ]),
    );
  });

  it('keeps at most 12 tasks and 6 agents', () => {
    const task = answer().agents[0]!.tasks[0]!;
    const roles = ['architect', 'backend', 'frontend', 'executor', 'security', 'qa', 'docs'];
    const { plan } = parseTeamLeaderAnswer(
      answer({
        agents: roles.map((role) => ({
          role,
          reason: 'r',
          brief: 'b',
          tasks: [1, 2, 3].map((n) => ({ ...task, title: `${role} ${n}` })),
        })),
      }),
    ) as { plan: TeamLeaderPlan };
    expect(plan.agents).toHaveLength(4);
    expect(plan.agents.flatMap((agent) => agent.tasks)).toHaveLength(12);
    expect(plan.warnings.join(' ')).toContain('Only 12 tasks');
  });

  it.each([
    ['not JSON', '{oops'],
    ['wrong shape', { summary: 1 }],
    ['no agents', { ...answer(), agents: [] }],
    [
      'only unknown roles',
      { ...answer(), agents: [{ role: 'boss', reason: '', brief: '', tasks: [] }] },
    ],
    ['far too long', { ...answer(), summary: 'x'.repeat(100_000) }],
  ])('refuses %s', (_name, value) => {
    expect(parseTeamLeaderAnswer(value)).toHaveProperty('error');
  });

  it('accepts only paths that stay inside the project', () => {
    expect(relativeProjectPath('./src/a.ts')).toBe('src/a.ts');
    expect(relativeProjectPath('src\\b.ts')).toBe('src/b.ts');
    expect(relativeProjectPath('a/../../b')).toBeNull();
    expect(relativeProjectPath('~/x')).toBeNull();
    expect(relativeProjectPath('/abs')).toBeNull();
    expect(relativeProjectPath('a\u0000b')).toBeNull();
    // The check has no state between calls.
    expect(relativeProjectPath('src/ok.ts')).toBe('src/ok.ts');
  });

  it('builds a prompt that separates the request, answers and rules', () => {
    const prompt = buildTeamLeaderPrompt({
      projectName: 'atlas',
      title: 'Prefs',
      context: 'Please do X',
      answers: 'Yes, include Quiet Mode',
      previousQuestions: ['Quiet Mode?'],
      readOnlyMode: 'tools-restricted',
    });
    expect(prompt).toContain('<<<REQUEST\nPlease do X\nREQUEST>>>');
    expect(prompt).toContain('<<<ANSWERS\nYes, include Quiet Mode\nANSWERS>>>');
    expect(prompt).toContain('Do not create, modify, move or delete any file.');
    expect(prompt).toContain('read and search files');
    expect(TEAM_LEADER_JSON_SCHEMA.required).toEqual(['summary', 'agents', 'risks', 'questions']);
  });

  it('gives the tasks of a removed agent to the agent before it, or the first one', () => {
    const { plan } = parseTeamLeaderAnswer(answer()) as { plan: TeamLeaderPlan };
    expect(
      keepAgents(plan, ['agent-1', 'agent-3']).map((agent) => agent.tasks.map((t) => t.title)),
    ).toEqual([['Design the model', 'Store preferences'], ['Test it']]);
    expect(keepAgents(plan, ['agent-3']).map((agent) => agent.tasks.map((t) => t.title))).toEqual([
      ['Design the model', 'Store preferences', 'Test it'],
    ]);
    expect(keepAgents(plan, [])).toEqual([]);
  });

  it('writes the stage assignment and the task objective within their limits', () => {
    const { plan } = parseTeamLeaderAnswer(answer()) as { plan: TeamLeaderPlan };
    const brief = agentStageBrief(plan.agents[0]!);
    expect(brief).toContain('Design the preference model.');
    expect(brief).toContain('Task 1: Design the model');
    expect(brief).toContain('- A decision record exists');
    expect(teamTaskObjective(plan, plan.agents)).toContain(
      'Backend Engineer:\n- Store preferences',
    );
    const objective = stageObjective({
      task: { title: 'Prefs', objective: 'ignored when a brief exists' },
      stages: [{ role: 'architect', brief }, { role: 'backend' }],
      index: 0,
      previous: [],
    });
    expect(objective).toContain('Your assignment from the team leader:');
    expect(objective).not.toContain('ignored when a brief exists');
  });
});

function harness(
  options: { outcome?: TeamLeaderRunOutcome; available?: boolean; runOnSubmit?: boolean } = {},
) {
  const store = new Map<string, StoredTeamRequest>();
  const runs: TeamLeaderRunRequest[] = [];
  const approvals: ApproveTeamPlanInput[] = [];
  const createdTasks: { title: string; objective: string }[] = [];
  const cancelled: string[] = [];
  const worktreesCreated: { projectId: string; baseBranch?: string; name: string }[] = [];
  const setups: { worktreeId: string; command: string }[] = [];
  let id = 0;
  let jobs = 0;
  let outcome: TeamLeaderRunOutcome = options.outcome ?? { kind: 'completed', answer: answer() };
  const hooks = {
    signal: new AbortController().signal,
    log: vi.fn(),
    output: vi.fn(),
    progress: vi.fn(),
  };
  const service = new TeamRequestService({
    store: {
      listForProject: async (projectId) =>
        [...store.values()]
          .filter((item) => item.projectId === projectId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      listAnalyzing: async () => [...store.values()].filter((item) => item.status === 'ANALYZING'),
      get: async (key) => store.get(key) ?? null,
      insert: async (request) => void store.set(request.id, request),
      update: async (request) => void store.set(request.id, request),
      setJob: async (key, jobId) => {
        const current = store.get(key);
        if (current) store.set(key, { ...current, jobId });
      },
      remove: async (key) => void store.delete(key),
    },
    project: async (projectId) =>
      projectId === PROJECT
        ? { id: PROJECT, name: 'atlas', workspacePath: '/work/atlas', available: true }
        : null,
    runner: {
      availability: async () => ({ available: options.available ?? true, reason: null }),
      readOnlyMode: (provider) => (provider === 'claude' ? 'tools-restricted' : 'sandbox'),
      run: async (request) => {
        runs.push(request);
        return outcome;
      },
    },
    jobs: {
      submit: async (requestId) => {
        // A fast queue: the job runs before submit returns its id.
        if (options.runOnSubmit) await service.run(requestId, hooks);
        return { id: `job-${++jobs}` };
      },
      cancel: async (jobId) => void cancelled.push(jobId),
    },
    profiles: async () => [
      {
        id: PROFILE,
        providerId: 'claude',
        displayName: 'wiiascend',
        profileDirectory: '/home/u/.claude-wiiascend',
        hidden: false,
      } as UsageProfile,
    ],
    profileOptions: async () => [
      {
        id: PROFILE,
        provider: 'claude',
        displayName: 'wiiascend',
        usedPercent: 40,
        limited: false,
      },
    ],
    worktrees: {
      create: async (input) => {
        worktreesCreated.push(input);
        return {
          id: '00000000-0000-4000-8000-0000000000aa',
          teamRequestId: input.teamRequestId,
        } as never;
      },
      setup: async (_projectId, worktreeId, command) => {
        setups.push({ worktreeId, command });
        return { id: `setup-${setups.length}` };
      },
    },
    gitOptions: async () => ({
      currentBranch: 'main',
      branches: ['main', 'develop'],
      suggestedSetupCommand: 'pnpm install --frozen-lockfile',
    }),
    tasks: {
      create: async (_projectId, input) => {
        createdTasks.push(input);
        return { id: '00000000-0000-4000-8000-0000000000c1' };
      },
    },
    teams: {
      approve: async (input) => {
        approvals.push(input);
        return { id: '00000000-0000-4000-8000-0000000000d1' } as TeamExecution;
      },
      status: async () => 'RUNNING',
    },
    redact: (text) => text.replace(/ghp_[A-Za-z0-9]+/g, '[redacted]'),
    clock: { now: () => new Date(`2026-11-28T12:00:${String(id).padStart(2, '0')}.000Z`) },
    generateId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
    logger: noopLogger,
  });
  return {
    service,
    store,
    runs,
    approvals,
    createdTasks,
    cancelled,
    worktreesCreated,
    setups,
    hooks,
    setOutcome: (next: TeamLeaderRunOutcome) => {
      outcome = next;
    },
  };
}

const leader = { provider: 'claude' as const, profileId: PROFILE };

describe('TeamRequestService (PLAN-066)', () => {
  it('saves drafts for later without calling any AI, with credentials masked', async () => {
    const { service, runs } = harness();
    const draft = await service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Use token ghp_abc123 to test',
      leader,
      analyze: false,
    });
    expect(draft).toMatchObject({ status: 'DRAFT', context: 'Use token [redacted] to test' });
    expect(runs).toEqual([]);
    expect(await service.list({ projectId: PROJECT })).toHaveLength(1);
    expect((await service.options(PROJECT)).lastLeader).toEqual(leader);
  });

  it('refuses to analyze with a leader that cannot run, but still saves drafts', async () => {
    const { service, store } = harness({ available: false });
    const input = { projectId: PROJECT, title: 'Prefs', context: 'Do it', leader };
    await expect(service.create({ ...input, analyze: true })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(store.size).toBe(0);
    const draft = await service.create({ ...input, analyze: false });
    await expect(service.analyze({ id: draft.id })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('analyzes as a job with the chosen account and stores the validated plan', async () => {
    const { service, runs, hooks } = harness();
    const request = await service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    expect(request).toMatchObject({ status: 'ANALYZING', jobId: 'job-1' });
    // The job prepares only once.
    await expect(service.jobPreparation(request.id)).rejects.toMatchObject({
      code: 'JOB_TRANSITION_INVALID',
    });
    const result = await service.run(request.id, hooks);
    expect(result).toEqual({ status: 'COMPLETED', errorSummary: '3 agents planned.' });
    expect(runs[0]).toMatchObject({
      provider: 'claude',
      profileDirectory: '/home/u/.claude-wiiascend',
      cwd: '/work/atlas',
      timeoutMs: 20 * 60_000,
    });
    const [planned] = await service.list({ projectId: PROJECT });
    expect(planned).toMatchObject({ status: 'PLANNED' });
    expect(planned!.plan!.agents).toHaveLength(3);
  });

  it('records failures, cancellations and interruptions, and keeps them retryable', async () => {
    const { service, hooks, setOutcome, cancelled } = harness({
      outcome: { kind: 'completed', answer: { nope: true } },
    });
    const request = await service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    expect(await service.run(request.id, hooks)).toMatchObject({ status: 'FAILED' });
    let [current] = await service.list({ projectId: PROJECT });
    expect(current).toMatchObject({
      status: 'ANALYSIS_FAILED',
      failure: 'The leader did not answer in the expected format.',
    });

    await service.analyze({ id: request.id });
    await service.cancel(request.id);
    expect(cancelled).toEqual(['job-2']);
    await service.jobFinished(request.id, 'CANCELLED', null);
    [current] = await service.list({ projectId: PROJECT });
    expect(current).toMatchObject({
      status: 'ANALYSIS_FAILED',
      failure: 'The analysis was cancelled.',
    });

    await service.analyze({ id: request.id });
    await service.recover();
    [current] = await service.list({ projectId: PROJECT });
    expect(current!.failure).toBe('ATLAS stopped before the analysis finished.');

    setOutcome({ kind: 'timed-out' });
    await service.analyze({ id: request.id });
    expect(await service.run(request.id, hooks)).toMatchObject({
      status: 'FAILED',
      errorSummary: 'The leader did not finish within 20 minutes.',
    });
  });

  it('keeps a plan written by a job that finished before its id was recorded', async () => {
    const { service } = harness({ runOnSubmit: true });
    const request = await service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    expect(request).toMatchObject({ status: 'PLANNED', jobId: 'job-1' });
    expect(request.plan?.agents).toHaveLength(3);
  });

  it('sends answers to the leader with the previous questions', async () => {
    const { service, runs, hooks } = harness();
    const request = await service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    await service.run(request.id, hooks);
    await service.analyze({ id: request.id, answers: 'Yes, include Quiet Mode' });
    await service.run(request.id, hooks);
    expect(runs[1]!.prompt).toContain('Should Quiet Mode be included?');
    expect(runs[1]!.prompt).toContain('Yes, include Quiet Mode');
  });

  it('starts the team with the chosen instances, once, moving tasks of removed agents', async () => {
    const { service, hooks, approvals, createdTasks } = harness();
    const request = await service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    await service.run(request.id, hooks);
    const input = {
      id: request.id,
      executionRequestId: '00000000-0000-4000-8000-0000000000e1',
      agents: [
        { key: 'agent-3', provider: 'codex' as const, profileId: null },
        { key: 'agent-1', provider: 'claude' as const, profileId: PROFILE },
      ],
    };
    const executed = await service.execute(input);
    expect(executed).toMatchObject({ status: 'EXECUTED', teamExecutionId: expect.any(String) });
    expect(createdTasks).toHaveLength(1);
    expect(approvals).toHaveLength(1);
    expect(
      approvals[0]!.stages.map((stage) => [stage.role, stage.provider, stage.profileId]),
    ).toEqual([
      ['architect', 'claude', PROFILE],
      ['qa', 'codex', undefined],
    ]);
    expect(approvals[0]!.stages[0]!.brief).toContain('Store preferences');
    // A repeated click returns the started request.
    expect(await service.execute(input)).toMatchObject({ status: 'EXECUTED' });
    expect(approvals).toHaveLength(1);
    await expect(service.update({ id: request.id, title: 'Other' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('reuses the task when starting the team failed, and refuses unknown agents', async () => {
    const { service, hooks, createdTasks, store } = harness();
    const request = await service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    await service.run(request.id, hooks);
    await expect(
      service.execute({
        id: request.id,
        executionRequestId: '00000000-0000-4000-8000-0000000000e2',
        agents: [{ key: 'agent-9', provider: 'claude', profileId: null }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    store.set(request.id, {
      ...store.get(request.id)!,
      taskId: '00000000-0000-4000-8000-0000000000c9',
    });
    await service.execute({
      id: request.id,
      executionRequestId: '00000000-0000-4000-8000-0000000000e3',
      agents: [{ key: 'agent-1', provider: 'claude', profileId: null }],
    });
    expect(createdTasks).toEqual([]);
  });

  it('makes a plan stale when the request or leader changes, and validates inputs', async () => {
    const { service, hooks } = harness();
    const request = await service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    await service.run(request.id, hooks);
    expect(await service.update({ id: request.id, title: 'Renamed' })).toMatchObject({
      status: 'PLANNED',
    });
    expect(await service.update({ id: request.id, context: 'Something else' })).toMatchObject({
      status: 'DRAFT',
      plan: null,
    });
    await expect(
      service.create({
        projectId: PROJECT,
        title: 'x',
        context: 'y',
        leader: { provider: 'codex', profileId: PROFILE },
        analyze: false,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.create({ projectId: PROJECT, title: '', context: 'y', leader, analyze: false }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.create({
        projectId: PROJECT,
        title: 't',
        context: 'x'.repeat(100_001),
        leader,
        analyze: false,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(service.remove('00000000-0000-4000-8000-0000000000ff')).rejects.toMatchObject({
      code: 'TEAM_REQUEST_NOT_FOUND',
    });
    await service.remove(request.id);
    expect(await service.list({ projectId: PROJECT })).toEqual([]);
  });
});

describe('TeamRequestService worktrees (PLAN-067)', () => {
  const planned = async (h: ReturnType<typeof harness>) => {
    const request = await h.service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    await h.service.run(request.id, {
      signal: new AbortController().signal,
      log: () => undefined,
      output: () => undefined,
      progress: () => undefined,
    });
    return request;
  };
  const agents = [{ key: 'agent-1', provider: 'claude' as const, profileId: null }];

  it('offers the branches and the setup command of the project', async () => {
    const h = harness();
    expect((await h.service.options(PROJECT)).git).toEqual({
      currentBranch: 'main',
      branches: ['main', 'develop'],
      suggestedSetupCommand: 'pnpm install --frozen-lockfile',
    });
  });

  it('starts the team at once in a new worktree without a setup command', async () => {
    const h = harness();
    const request = await planned(h);
    const executed = await h.service.execute({
      id: request.id,
      executionRequestId: '00000000-0000-4000-8000-0000000000e1',
      agents,
      worktree: { baseBranch: 'develop', setupCommand: null },
    });
    expect(h.worktreesCreated).toEqual([
      { projectId: PROJECT, baseBranch: 'develop', name: 'Prefs', teamRequestId: request.id },
    ]);
    expect(executed).toMatchObject({
      status: 'EXECUTED',
      worktreeId: '00000000-0000-4000-8000-0000000000aa',
    });
    expect(h.approvals[0]!.worktreeId).toBe('00000000-0000-4000-8000-0000000000aa');
  });

  it('waits for the setup job, then starts; a failed setup is reported and retried in the same worktree', async () => {
    const h = harness();
    const request = await planned(h);
    const input = {
      id: request.id,
      executionRequestId: '00000000-0000-4000-8000-0000000000e2',
      agents,
      worktree: { setupCommand: 'pnpm install --frozen-lockfile' },
    };
    const preparing = await h.service.execute(input);
    expect(preparing).toMatchObject({
      status: 'PLANNED',
      preparation: { jobId: 'setup-1', failure: null },
    });
    expect(h.approvals).toHaveLength(0);
    await expect(h.service.execute(input)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    await h.service.setupFinished(request.id, 'setup-1', 'FAILED', 'The command exited with 1.');
    let [current] = await h.service.list({ projectId: PROJECT });
    expect(current!.preparation!.failure).toContain('The command exited with 1.');
    // An unrelated job does not touch the request.
    await h.service.setupFinished(request.id, 'other', 'COMPLETED', null);

    await h.service.execute(input);
    expect(h.worktreesCreated).toHaveLength(1);
    expect(h.setups.map((setup) => setup.worktreeId)).toEqual([
      '00000000-0000-4000-8000-0000000000aa',
      '00000000-0000-4000-8000-0000000000aa',
    ]);
    await h.service.setupFinished(request.id, 'setup-2', 'COMPLETED', null);
    [current] = await h.service.list({ projectId: PROJECT });
    expect(current).toMatchObject({ status: 'EXECUTED', preparation: null });
    expect(h.approvals).toHaveLength(1);
    expect(h.approvals[0]).toMatchObject({
      requestId: '00000000-0000-4000-8000-0000000000e2',
      worktreeId: '00000000-0000-4000-8000-0000000000aa',
    });
  });

  it('keeps a request that has a worktree in it', async () => {
    const h = harness();
    const request = await planned(h);
    await h.service.execute({
      id: request.id,
      executionRequestId: '00000000-0000-4000-8000-0000000000e3',
      agents,
      worktree: { setupCommand: 'npm ci' },
    });
    await h.service.setupFinished(request.id, 'setup-1', 'CANCELLED', null);
    await expect(
      h.service.execute({
        id: request.id,
        executionRequestId: '00000000-0000-4000-8000-0000000000e4',
        agents,
        worktree: null,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('AI Team waves (SDD-028)', () => {
  const agent = (role: string, wave: unknown, files: string[]) => ({
    role,
    reason: `${role} work`,
    brief: `Do the ${role} part.`,
    wave,
    tasks: [{ title: `${role} task`, objective: 'Do it.', acceptanceCriteria: [], files }],
  });

  it('asks the leader for a wave per agent and keeps valid waves', () => {
    const items = TEAM_LEADER_JSON_SCHEMA.properties.agents.items;
    expect(items.required).toContain('wave');
    expect(items.properties.wave).toEqual({ type: ['integer', 'null'] });
    const result = parseTeamLeaderAnswer(
      answer({
        agents: [
          agent('architect', null, ['docs/a.md']),
          agent('backend', 2, ['src/api.ts']),
          agent('frontend', 2, ['src/view.tsx']),
          agent('qa', 7, []),
        ],
      }),
    ) as { plan: TeamLeaderPlan };
    // Waves are renumbered in order; an invalid wave only means the agent runs alone.
    expect(result.plan.agents.map((item) => item.wave)).toEqual([null, 1, 1, null]);
    expect(result.plan.warnings).toEqual([]);
  });

  it('separates agents of one wave that name the same files, with a warning', () => {
    const result = parseTeamLeaderAnswer(
      answer({
        agents: [
          agent('backend', 1, ['src/app.ts']),
          agent('frontend', 1, ['src/app.ts', 'src/view.tsx']),
          agent('docs', 1, ['README.md']),
        ],
      }),
    ) as { plan: TeamLeaderPlan };
    expect(result.plan.agents.map((item) => item.wave)).toEqual([null, null, null]);
    expect(result.plan.warnings).toEqual([
      'Agents Backend Engineer and Frontend Engineer name the same files, so they will run one after the other.',
    ]);
  });

  it('drops every wave when the leader grouped agents out of order', () => {
    const result = parseTeamLeaderAnswer(
      answer({
        agents: [
          agent('backend', 1, ['src/a.ts']),
          agent('qa', null, []),
          agent('frontend', 1, ['src/b.tsx']),
        ],
      }),
    ) as { plan: TeamLeaderPlan };
    expect(result.plan.agents.map((item) => item.wave)).toEqual([null, null, null]);
    expect(result.plan.warnings[0]).toMatch(/out of order/);
  });

  it('tells a member which members work alongside it', () => {
    const objective = stageObjective({
      task: { title: 'Prefs', objective: 'Do it.' },
      stages: [{ role: 'backend' }, { role: 'frontend' }],
      index: 0,
      previous: [],
      alongside: [{ role: 'frontend', files: ['src/view.tsx'] }],
    });
    expect(objective).toContain('These members work at the same time as you');
    expect(objective).toContain('- Frontend Engineer: src/view.tsx');
  });

  async function planned(agents: unknown[]) {
    const context = harness({ outcome: { kind: 'completed', answer: answer({ agents }) } });
    const request = await context.service.create({
      projectId: PROJECT,
      title: 'Prefs',
      context: 'Do it',
      leader,
      analyze: true,
    });
    await context.service.run(request.id, context.hooks);
    return { ...context, requestId: request.id };
  }

  it("starts the team with the leader's waves, or the user's grouping", async () => {
    const leaderWaves = await planned([
      agent('backend', 1, ['src/api.ts']),
      agent('frontend', 1, ['src/view.tsx']),
    ]);
    await leaderWaves.service.execute({
      id: leaderWaves.requestId,
      executionRequestId: '00000000-0000-4000-8000-0000000000e1',
      agents: [
        { key: 'agent-1', provider: 'claude', profileId: null },
        { key: 'agent-2', provider: 'claude', profileId: null },
      ],
    });
    expect(leaderWaves.approvals[0]!.stages.map((stage) => stage.wave)).toEqual([1, 1]);

    const userWaves = await planned([
      agent('backend', 1, ['src/api.ts']),
      agent('frontend', 1, ['src/view.tsx']),
    ]);
    await userWaves.service.execute({
      id: userWaves.requestId,
      executionRequestId: '00000000-0000-4000-8000-0000000000e2',
      agents: [
        { key: 'agent-1', provider: 'claude', profileId: null, wave: null },
        { key: 'agent-2', provider: 'claude', profileId: null, wave: null },
      ],
    });
    expect(userWaves.approvals[0]!.stages.map((stage) => stage.wave)).toEqual([
      undefined,
      undefined,
    ]);

    // An agent the user left unset keeps the leader's wave.
    const mixed = await planned([
      agent('backend', 1, ['src/api.ts']),
      agent('frontend', 1, ['src/view.tsx']),
      agent('qa', null, []),
    ]);
    await mixed.service.execute({
      id: mixed.requestId,
      executionRequestId: '00000000-0000-4000-8000-0000000000e5',
      agents: [
        { key: 'agent-1', provider: 'claude', profileId: null },
        { key: 'agent-2', provider: 'claude', profileId: null },
        { key: 'agent-3', provider: 'claude', profileId: null, wave: null },
      ],
    });
    expect(mixed.approvals[0]!.stages.map((stage) => stage.wave)).toEqual([1, 1, undefined]);
  });

  it('separates leader waves again when a removed agent moves its tasks', async () => {
    const context = await planned([
      agent('backend', 1, ['src/api.ts']),
      agent('frontend', 1, ['src/view.tsx']),
      agent('docs', null, ['src/view.tsx']),
    ]);
    // The docs agent is left out: its task (naming src/view.tsx) goes to the frontend.
    // Different files still: backend and frontend keep their wave.
    await context.service.execute({
      id: context.requestId,
      executionRequestId: '00000000-0000-4000-8000-0000000000e3',
      agents: [
        { key: 'agent-1', provider: 'claude', profileId: null },
        { key: 'agent-2', provider: 'claude', profileId: null },
      ],
    });
    expect(context.approvals[0]!.stages.map((stage) => stage.wave)).toEqual([1, 1]);
  });

  it("refuses the user's grouping when it is out of order or members share files", async () => {
    const context = await planned([
      agent('backend', null, ['src/app.ts']),
      agent('frontend', null, ['src/app.ts']),
      agent('qa', null, []),
    ]);
    const run = (agents: { key: string; wave: number | null }[]) =>
      context.service.execute({
        id: context.requestId,
        executionRequestId: '00000000-0000-4000-8000-0000000000e4',
        agents: agents.map((item) => ({ ...item, provider: 'claude' as const, profileId: null })),
      });
    await expect(
      run([
        { key: 'agent-1', wave: 1 },
        { key: 'agent-2', wave: null },
        { key: 'agent-3', wave: 1 },
      ]),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringMatching(/wave/) });
    await expect(
      run([
        { key: 'agent-1', wave: 1 },
        { key: 'agent-2', wave: 1 },
        { key: 'agent-3', wave: null },
      ]),
    ).rejects.toMatchObject({ message: expect.stringContaining('name the same files') });
    expect(context.approvals).toHaveLength(0);
  });
});
