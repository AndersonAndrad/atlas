import { isFinalTerminalStatus, type TerminalStatus } from './terminal.js';

// ---------------------------------------------------------------------------
// Terminal activity status (SDD-023 Task A02)
// ---------------------------------------------------------------------------

/**
 * `RUNNING`: started and not finished. `ATTENTION_REQUIRED`: finished successfully, waiting
 * for the user's review. `FAILED`: finished with an error. `INTERRUPTED`: its terminal or
 * ATLAS stopped before it reported its end.
 */
export const TERMINAL_ACTIVITY_STATES = [
  'RUNNING',
  'ATTENTION_REQUIRED',
  'FAILED',
  'INTERRUPTED',
] as const;
export type TerminalActivityState = (typeof TERMINAL_ACTIVITY_STATES)[number];

/**
 * A tracked operation in a terminal. Only operations that report their own start and end
 * are tracked: today the Claude Code and Codex wrappers. Shell commands are not.
 */
export interface TerminalActivity {
  terminalId: string;
  kind: 'ai';
  provider: 'claude' | 'codex';
  /** The operation's own id (the wrapper's run). */
  ref: string;
  state: TerminalActivityState;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  /** Set only by an explicit "Mark as reviewed". */
  acknowledgedAt: string | null;
  /** The shared-context session recording it, when the project keeps one. */
  contextSessionId: string | null;
}

// ---------------------------------------------------------------------------
// Turns of a running AI session (PLAN-089)
// ---------------------------------------------------------------------------

/**
 * Where a running Claude Code session is in its conversation, reported by its hooks.
 * `WORKING`: a prompt is being answered. `RESPONDED`: it finished answering. `WAITING`: it
 * asks the user for a permission. `IDLE`: it waits for the next prompt with nothing new
 * (e.g. the user interrupted it).
 */
export const TERMINAL_TURN_PHASES = ['WORKING', 'RESPONDED', 'WAITING', 'IDLE'] as const;
export type TerminalTurnPhase = (typeof TERMINAL_TURN_PHASES)[number];

/** The latest turn phase of a running AI activity. Kept in memory only. */
export interface TerminalTurn {
  /** The activity (wrapper run) it belongs to. */
  ref: string;
  phase: TerminalTurnPhase;
  /** When the phase was reported; identifies the response a user has seen. */
  at: string;
}

/** Running and unreviewed activities of a terminal, plus its last reviewed one. */
export interface TerminalActivitySummary {
  terminalId: string;
  /** Running or finished and not reviewed, oldest first. */
  activities: TerminalActivity[];
  /** The most recently reviewed activity, when it is newer than every other activity. */
  reviewed: TerminalActivity | null;
  /**
   * The turn of the newest running activity that reports turns (PLAN-089); null when none
   * does (Codex, sessions started with their own settings, or hooks turned off).
   */
  turn: TerminalTurn | null;
}

/** What a terminal tab shows, by precedence (FR-005). */
export const TERMINAL_INDICATORS = [
  'DISCONNECTED',
  'FAILED',
  'ATTENTION_REQUIRED',
  'AI_WAITING',
  'AI_RESPONDED',
  'AI_RUNNING',
  'AI_IDLE',
  'REVIEWED',
  'IDLE',
] as const;
export type TerminalIndicator = (typeof TERMINAL_INDICATORS)[number];

/**
 * The tab status, highest precedence first (FR-005): a disconnected terminal, then any failed
 * activity, any result waiting for review, a running AI, a reviewed result, then idle. A live
 * PTY alone is IDLE; green (REVIEWED) only follows an explicit review. Results still waiting
 * for review on a disconnected terminal are reported by `hasPendingReview`.
 *
 * PLAN-089: a running AI that reports turns is split by its turn: asking for a permission
 * (AI_WAITING), an answer the user has not seen yet (AI_RESPONDED, unless `seenTurnAt` is
 * that answer's `at`), working (AI_RUNNING) or waiting for the next prompt (AI_IDLE).
 */
export function terminalIndicator(
  status: TerminalStatus,
  summary: TerminalActivitySummary | undefined,
  seenTurnAt?: string | null,
): TerminalIndicator {
  if (isFinalTerminalStatus(status) || status === 'TERMINATING') return 'DISCONNECTED';
  const activities = summary?.activities ?? [];
  if (activities.some((item) => item.state === 'FAILED')) return 'FAILED';
  if (
    activities.some((item) => item.state === 'ATTENTION_REQUIRED' || item.state === 'INTERRUPTED')
  ) {
    return 'ATTENTION_REQUIRED';
  }
  if (activities.some((item) => item.state === 'RUNNING')) {
    return turnIndicator(summary?.turn ?? null, seenTurnAt ?? null);
  }
  if (summary?.reviewed != null) return 'REVIEWED';
  return 'IDLE';
}

function turnIndicator(turn: TerminalTurn | null, seenTurnAt: string | null): TerminalIndicator {
  switch (turn?.phase) {
    case 'WAITING':
      return 'AI_WAITING';
    case 'RESPONDED':
      return turn.at === seenTurnAt ? 'AI_IDLE' : 'AI_RESPONDED';
    case 'IDLE':
      return 'AI_IDLE';
    default:
      // WORKING, or a session that does not report turns: running as before PLAN-089.
      return 'AI_RUNNING';
  }
}

/** Whether "Mark as reviewed" has something to acknowledge. */
export function hasPendingReview(summary: TerminalActivitySummary | undefined): boolean {
  return (summary?.activities ?? []).some((item) => item.state !== 'RUNNING');
}
