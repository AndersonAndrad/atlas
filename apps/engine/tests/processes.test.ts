import path from 'node:path';
import type {
  BackgroundJob,
  GitOperation,
  TaskExecution,
  TeamExecution,
  TerminalSession,
} from '@atlas/contracts';
import { redactCredentials } from '@atlas/git';
import type { PreCommitStepRunner } from '@atlas/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../../../tests/support/temp.js';
import { parsePsOutput, shellCommand } from '../src/adapters/process-commands.js';
import { createEngine, type Engine } from '../src/index.js';
import { processOverview } from '../src/processes.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('process commands (PLAN-068)', () => {
  const ps = [
    '  100     1 /bin/zsh -l',
    '  200   100 pnpm run test',
    '  201   200 node vitest',
    '  300   100 sleep 5',
    'garbage',
  ].join('\n');

  it('reads ps output and what a shell started', () => {
    const entries = parsePsOutput(ps);
    expect(entries).toHaveLength(4);
    expect(shellCommand(entries, 100)).toBe('pnpm run test (+1 more)');
    expect(shellCommand(entries, 200)).toBe('node vitest');
    expect(shellCommand(entries, 999)).toBeNull();
  });
});

describe('process overview (PLAN-068)', () => {
  const session = (n: number, overrides: Partial<TerminalSession> = {}) =>
    ({
      id: id(n),
      title: `Terminal ${n}`,
      projectId: id(50),
      currentCwd: '/work/app',
      status: 'RUNNING',
      pid: n * 100,
      createdAt: '2026-11-28T10:00:00.000Z',
      ...overrides,
    }) as TerminalSession;

  it('lists busy terminals with masked commands, agents grouped by team, jobs and Git', async () => {
    const team = {
      id: id(70),
      taskId: id(80),
      projectId: id(50),
      status: 'RUNNING',
      currentStage: 1,
      stages: [
        { role: 'architect', executionIds: [id(90)], terminalId: id(1) },
        { role: 'backend', executionIds: [id(91)], terminalId: id(2) },
      ],
      worktree: { id: id(60), path: '/work/app.worktrees/x', branch: 'atlas/team/x' },
    } as unknown as TeamExecution;
    const overview = await processOverview({
      terminals: () => [session(1), session(2), session(3, { status: 'EXITED' as never })],
      closeInfo: (terminalId) =>
        terminalId === id(1)
          ? { requiresConfirmation: true, processName: 'node' }
          : { requiresConfirmation: false },
      processes: async () =>
        parsePsOutput(
          '  100 1 zsh\n  101 100 deploy --token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
        ),
      projectNames: async () => new Map([[id(50), 'App']]),
      jobs: () => [
        {
          id: id(40),
          type: 'COMMAND',
          status: 'RUNNING',
          title: 'pnpm install',
          progress: { stage: 'Running', percent: null },
          projectId: id(50),
          startedAt: '2026-11-28T10:00:00.000Z',
        } as unknown as BackgroundJob,
      ],
      taskExecutions: async () =>
        [
          {
            id: id(91),
            taskId: id(80),
            provider: 'claude',
            status: 'RUNNING',
            terminalId: id(2),
            projectId: id(50),
          },
          {
            id: id(92),
            taskId: id(81),
            provider: 'codex',
            status: 'LAUNCHING',
            terminalId: id(3),
            projectId: id(50),
          },
        ] as unknown as TaskExecution[],
      teams: async () => [team],
      taskTitles: async () =>
        new Map([
          [id(80), 'Prefs'],
          [id(81), 'Docs'],
        ]),
      gitOperations: () =>
        [
          {
            id: id(30),
            kind: 'push',
            repositoryRoot: '/work/app',
            status: 'running',
            startedAt: 'x',
          },
          {
            id: id(31),
            kind: 'commit',
            repositoryRoot: '/work/app',
            status: 'succeeded',
            startedAt: 'x',
          },
        ] as unknown as GitOperation[],
      redact: redactCredentials,
      now: () => new Date('2026-11-28T12:00:00.000Z'),
    });
    expect(overview.terminals).toHaveLength(2);
    expect(overview.terminals[0]).toMatchObject({
      busy: true,
      processName: 'node',
      projectName: 'App',
    });
    expect(overview.terminals[0]!.commandLine).toContain('deploy --token');
    expect(overview.terminals[0]!.commandLine).not.toContain('ghp_abcdef');
    expect(overview.terminals[1]).toMatchObject({ busy: false, commandLine: null });
    expect(overview.agents.map((agent) => agent.title)).toEqual([
      'Codex · Docs',
      'Team · Prefs · agent 2 of 2 (Backend Engineer)',
    ]);
    expect(overview.agents[1]).toMatchObject({
      worktreePath: '/work/app.worktrees/x',
      terminalId: id(2),
    });
    expect(overview.git.map((operation) => operation.kind)).toEqual(['push']);
    // One busy terminal, one job, two agents and one Git operation.
    expect(overview.active).toBe(5);
  });
});

describe('commit checks run by hand (PLAN-068)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let engine: Engine;
  let projectId: string;
  const runs: { command: string; cwd: string }[] = [];
  let release: (() => void) | null = null;
  const runner: PreCommitStepRunner = {
    run: async (step, options) => {
      runs.push({ command: step.command, cwd: options.cwd });
      if (step.command === 'wait') {
        await new Promise<void>((resolve) => {
          release = resolve;
          options.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return {
          status: 'cancelled',
          exitCode: null,
          detail: 'stopped',
          output: '',
          durationMs: 5,
        };
      }
      return {
        status: step.command === 'fail' ? 'failed' : 'passed',
        exitCode: step.command === 'fail' ? 1 : 0,
        detail: step.command === 'fail' ? 'exited with code 1' : 'exited with code 0',
        output: 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 ok',
        durationMs: 12,
      };
    },
  };
  const step = (command: string) => ({
    name: 'Tests',
    command,
    mode: 'complete' as const,
    timeoutSeconds: 60,
    readyAfterSeconds: 2,
    readyText: null,
  });

  beforeEach(async () => {
    temp = createTempDir();
    runs.length = 0;
    engine = createEngine({
      dataDir: path.join(temp.dir, 'data'),
      component: 'test',
      preCommitRunner: runner,
    });
    projectId = (await engine.createProject({ name: 'app', workspacePath: temp.dir })).id;
  });
  afterEach(async () => {
    await engine.shutdown();
    temp.cleanup();
  });

  it('runs a step as typed in the project folder, masks its output and can stop it', async () => {
    const passed = await engine.runPreCommitStep({ runId: id(1), projectId, step: step('ok') });
    expect(passed).toMatchObject({ status: 'passed', exitCode: 0, durationMs: 12 });
    expect(passed.output).not.toContain('ghp_abcdef');
    expect(runs[0]!.cwd).toBe(temp.dir);
    expect(
      await engine.runPreCommitStep({ runId: id(2), projectId, step: step('fail') }),
    ).toMatchObject({ status: 'failed', detail: 'exited with code 1' });

    const waiting = engine.runPreCommitStep({ runId: id(3), projectId, step: step('wait') });
    await new Promise((resolve) => setTimeout(resolve, 20));
    engine.cancelPreCommitStep(id(3));
    expect(await waiting).toMatchObject({ status: 'cancelled' });
    void release;

    await expect(
      engine.runPreCommitStep({ runId: id(4), projectId, step: { ...step('ok'), command: '' } }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const { createEngineDispatcher } = await import('../src/rpc/dispatcher.js');
    await expect(
      createEngineDispatcher(engine).call(
        'git.runPreCommitStep',
        [{ runId: id(5), projectId, step: step('ok') }],
        'cli',
      ),
    ).rejects.toBeTruthy();
  });
});
