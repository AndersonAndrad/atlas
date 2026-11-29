import type { IpcResult, TeamExecution, TeamStage, TerminalEvent } from '@atlas/contracts';
import type { TerminalEventMessage } from '@atlas/contracts/ipc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Agents console store (SDD-028 C) against a stubbed preload bridge: no Engine, no IPC.
// There is no DOM in these tests, so React's `useSyncExternalStore` is replaced by a direct
// read that also subscribes once, as a mounted component would.

function stage(overrides: Partial<TeamStage> = {}): TeamStage {
  return {
    role: 'backend',
    provider: 'claude',
    profileId: null,
    profileName: null,
    status: 'RUNNING',
    executionIds: ['r1'],
    sessionIds: [null],
    terminalId: 't1',
    exitCode: null,
    startedAt: '2026-11-28T10:00:00.000Z',
    endedAt: null,
    changedFiles: [],
    commits: [],
    ...overrides,
  };
}

function team(id: string, overrides: Partial<TeamExecution> = {}): TeamExecution {
  return {
    id,
    requestId: `req-${id}`,
    taskId: 'task',
    projectId: 'p1',
    workspacePath: null,
    status: 'RUNNING',
    pause: null,
    pauseDetail: null,
    advance: 'automatic',
    terminalGroupId: 'g1',
    stages: [stage(), stage({ role: 'frontend', terminalId: 't2', wave: 1 })],
    currentStage: 0,
    runningStages: [0, 1],
    complexity: 'MEDIUM',
    preflight: null,
    approvedAt: '2026-11-28T10:00:00.000Z',
    finishedAt: null,
    reviewedAt: null,
    summary: null,
    ...overrides,
  } as TeamExecution;
}

const ok = <T>(data: T): Promise<IpcResult<T>> => Promise.resolve({ ok: true, data });

let bridge: {
  activeTeamExecutions: ReturnType<typeof vi.fn>;
  markTeamStageSeen: ReturnType<typeof vi.fn>;
};
let emit: (event: Exclude<TerminalEvent, { type: 'output' }>) => void;
let restartEngine: () => void;
let notified: number;

async function loadStore() {
  vi.resetModules();
  vi.doMock('react', () => ({
    useSyncExternalStore: (subscribe: (listener: () => void) => void, read: () => unknown) => {
      subscribe(() => (notified += 1));
      return read();
    },
  }));
  return import('../src/renderer/src/agents/state/agent-executions');
}

beforeEach(() => {
  notified = 0;
  bridge = {
    activeTeamExecutions: vi.fn(() => ok([team('a')])),
    markTeamStageSeen: vi.fn((_target: unknown, id: string) => ok(team(id))),
  };
  vi.stubGlobal('window', {
    atlas: {
      ai: bridge,
      terminals: {
        onEvent: (listener: (message: TerminalEventMessage) => void) => {
          emit = (event) => listener({ event } as TerminalEventMessage);
          return () => undefined;
        },
      },
      app: {
        onEngineRestarted: (listener: () => void) => {
          restartEngine = listener;
          return () => undefined;
        },
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Agents console store', () => {
  it('loads once when first read, then follows team events and Engine restarts', async () => {
    const store = await loadStore();
    expect(store.useAgentExecutions().loading).toBe(true);
    await vi.waitFor(() => expect(store.useAgentExecutions().loading).toBe(false));
    expect(await snapshot(store)).toEqual(['a']);
    store.useAgentsAttentionCount();
    expect(bridge.activeTeamExecutions).toHaveBeenCalledTimes(1);

    // A new team and an update of a known one arrive as `team-execution` events.
    emit({ type: 'team-execution', execution: team('b') });
    const flagged = team('a', {
      stages: [
        stage(),
        stage({
          role: 'frontend',
          terminalId: 't2',
          attention: { reason: 'unseen', since: '2026-11-28T10:00:00.000Z', notifiedAt: null },
        }),
      ],
    });
    emit({ type: 'team-execution', execution: flagged });
    expect(await snapshot(store)).toEqual(expect.arrayContaining(['a', 'b']));
    expect(store.useAgentsAttentionCount()).toBe(1);
    expect(store.useAgentMemberOfTerminal('t2')).toMatchObject({ stageIndex: 1 });
    expect(store.useAgentMemberOfTerminal('unknown')).toBeNull();
    expect(notified).toBeGreaterThan(0);

    // A team that ends stays listed, even when the next load no longer returns it.
    emit({
      type: 'team-execution',
      execution: team('a', { status: 'REVIEW_REQUIRED', runningStages: [] }),
    });
    bridge.activeTeamExecutions.mockImplementation(() => ok([team('b')]));
    restartEngine();
    await vi.waitFor(() => expect(bridge.activeTeamExecutions).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(store.useAgentExecutions().loading).toBe(false));
    expect((await snapshot(store)).sort()).toEqual(['a', 'b']);
    expect(store.useAgentsAttentionCount()).toBe(0);
  });

  it('removes an ended team on request and never brings it back', async () => {
    const store = await loadStore();
    await store.reloadAgentExecutions();
    // An active team cannot be dismissed.
    store.dismissAgentExecution('a');
    expect(await snapshot(store)).toEqual(['a']);
    store.putAgentExecution(team('a', { status: 'CANCELLED', runningStages: [] }));
    store.dismissAgentExecution('a');
    expect(await snapshot(store)).toEqual([]);
    store.putAgentExecution(team('a', { status: 'CANCELLED', runningStages: [] }));
    await store.reloadAgentExecutions();
    expect(await snapshot(store)).toEqual([]);
  });

  it('reports a load failure without dropping what it had', async () => {
    const store = await loadStore();
    await store.reloadAgentExecutions();
    bridge.activeTeamExecutions.mockImplementation(() =>
      Promise.resolve({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Engine unavailable.', issues: [] },
      }),
    );
    await store.reloadAgentExecutions();
    await vi.waitFor(() =>
      expect(store.useAgentExecutions()).toMatchObject({
        loading: false,
        error: 'Engine unavailable.',
      }),
    );
    expect(await snapshot(store)).toEqual(['a']);
  });

  it('tells the Engine a member was opened at most once a minute, unless it is flagged', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-28T10:10:00.000Z') });
    const store = await loadStore();
    const running = team('a');
    store.reportMemberSeen(running, 1);
    store.reportMemberSeen(running, 1);
    expect(bridge.markTeamStageSeen).toHaveBeenCalledTimes(1);
    expect(bridge.markTeamStageSeen).toHaveBeenCalledWith({ projectId: 'p1' }, 'a', 1);
    vi.advanceTimersByTime(59_000);
    store.reportMemberSeen(running, 1);
    expect(bridge.markTeamStageSeen).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    store.reportMemberSeen(running, 1);
    expect(bridge.markTeamStageSeen).toHaveBeenCalledTimes(2);
    // A flagged member is reported again soon, so its badge clears.
    const flagged = team('a', {
      stages: [
        stage(),
        stage({
          role: 'frontend',
          terminalId: 't2',
          attention: { reason: 'quiet', since: '2026-11-28T10:00:00.000Z', notifiedAt: null },
        }),
      ],
    });
    vi.advanceTimersByTime(5_000);
    store.reportMemberSeen(flagged, 1);
    expect(bridge.markTeamStageSeen).toHaveBeenCalledTimes(3);
    // Ended teams and unknown members are never reported.
    store.reportMemberSeen(team('c', { status: 'CANCELLED' }), 0);
    store.reportMemberSeen(running, 5);
    expect(bridge.markTeamStageSeen).toHaveBeenCalledTimes(3);
  });

  it('ignores a failed seen report', async () => {
    bridge.markTeamStageSeen.mockImplementation(() => Promise.reject(new Error('gone')));
    const store = await loadStore();
    store.reportMemberSeen(team('a'), 0);
    await vi.waitFor(() => expect(bridge.markTeamStageSeen).toHaveBeenCalledTimes(1));
    expect(store.useAgentExecutions().error).toBeNull();
  });
});

async function snapshot(store: Awaited<ReturnType<typeof loadStore>>) {
  await Promise.resolve();
  return store.useAgentExecutions().executions.map((item) => item.id);
}
