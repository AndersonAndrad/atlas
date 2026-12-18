import type {
  IpcResult,
  TerminalActivitySummary,
  TerminalEvent,
  TerminalTurnPhase,
} from '@atlas/contracts';
import type { TerminalEventMessage } from '@atlas/contracts/ipc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Which Claude Code answers the user has seen (PLAN-089), against a stubbed preload bridge.
// There is no DOM here, so React's `useSyncExternalStore` is replaced by a direct read that
// also subscribes, as a mounted component would.

const T1 = '00000000-0000-4000-8000-000000000001';
const T2 = '00000000-0000-4000-8000-000000000002';

const ok = <T>(data: T): Promise<IpcResult<T>> => Promise.resolve({ ok: true, data });

function summary(
  terminalId: string,
  phase: TerminalTurnPhase,
  at: string,
): TerminalActivitySummary {
  return {
    terminalId,
    activities: [
      {
        terminalId,
        kind: 'ai',
        provider: 'claude',
        ref: 'run',
        state: 'RUNNING',
        startedAt: '2026-12-18T10:00:00.000Z',
        finishedAt: null,
        exitCode: null,
        acknowledgedAt: null,
        contextSessionId: null,
      },
    ],
    reviewed: null,
    turn: { ref: 'run', phase, at },
  };
}

let emit: (event: Exclude<TerminalEvent, { type: 'output' }>) => void;
let notified: number;

async function loadStore() {
  vi.resetModules();
  vi.doMock('react', () => ({
    useSyncExternalStore: (subscribe: (listener: () => void) => void, read: () => unknown) => {
      subscribe(() => (notified += 1));
      return read();
    },
  }));
  const store = await import('../src/renderer/src/terminal/state/terminal-activity');
  // Subscribes, then waits for the initial (empty) list.
  store.useTerminalActivity(T1);
  await Promise.resolve();
  await Promise.resolve();
  return store;
}

beforeEach(() => {
  notified = 0;
  vi.stubGlobal('window', {
    atlas: {
      terminals: {
        activities: vi.fn(() => ok([])),
        onEvent: (listener: (message: TerminalEventMessage) => void) => {
          emit = (event) => listener({ event } as TerminalEventMessage);
          return () => undefined;
        },
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('seen Claude Code answers (PLAN-089)', () => {
  it('keeps an answer unseen until its terminal is looked at', async () => {
    const store = await loadStore();
    emit({ type: 'terminal-activity', summary: summary(T1, 'RESPONDED', 'a1') });
    expect(store.useSeenTurn(T1)).toBeNull();

    store.setFocusedTerminal(T1);
    expect(store.useSeenTurn(T1)).toBe('a1');
    expect(notified).toBeGreaterThan(0);
  });

  it('sees an answer at once in the terminal the user looks at, and not elsewhere', async () => {
    const store = await loadStore();
    store.setFocusedTerminal(T1);
    emit({ type: 'terminal-activity', summary: summary(T1, 'RESPONDED', 'a1') });
    emit({ type: 'terminal-activity', summary: summary(T2, 'RESPONDED', 'b1') });
    expect(store.useSeenTurn(T1)).toBe('a1');
    expect(store.useSeenTurn(T2)).toBeNull();

    // Leaving the terminals view: a later answer waits to be seen.
    store.setFocusedTerminal(null);
    emit({ type: 'terminal-activity', summary: summary(T1, 'RESPONDED', 'a2') });
    expect(store.useSeenTurn(T1)).toBe('a1');
  });

  it('does not count other phases as seen and forgets removed terminals', async () => {
    const store = await loadStore();
    store.setFocusedTerminal(T1);
    emit({ type: 'terminal-activity', summary: summary(T1, 'WAITING', 'w1') });
    expect(store.useSeenTurn(T1)).toBeNull();
    emit({ type: 'terminal-activity', summary: summary(T1, 'RESPONDED', 'a1') });
    expect(store.useSeenTurn(T1)).toBe('a1');
    emit({ type: 'removed', sessionId: T1 } as Exclude<TerminalEvent, { type: 'output' }>);
    expect(store.useSeenTurn(T1)).toBeNull();
  });
});
