import type { TerminalActivitySummary } from '@atlas/contracts';
import { useSyncExternalStore } from 'react';
import { api, unwrap } from '@/api';
import { onTerminalLifecycle } from './terminal-events';

/**
 * Tracked activity of terminals (SDD-023 Task A02), shared by tabs, panes and the sidebar:
 * one request when first needed, then kept current by `terminal-activity` events. One
 * subscription for the whole renderer; reading it never polls.
 */
let summaries = new Map<string, TerminalActivitySummary>();
let subscribed = false;
/**
 * PLAN-089: the answer (turn `at`) the user has seen per terminal, and the terminal they
 * look at (the active pane of the shown workspace). Kept in the renderer only: what one
 * window showed says nothing about another.
 */
let seen = new Map<string, string>();
let focusedTerminalId: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Records the focused terminal's latest answer as seen; true when that changed anything. */
function seeFocusedTurn(): boolean {
  if (focusedTerminalId === null) return false;
  const turn = summaries.get(focusedTerminalId)?.turn;
  if (turn?.phase !== 'RESPONDED' || seen.get(focusedTerminalId) === turn.at) return false;
  seen = new Map(seen).set(focusedTerminalId, turn.at);
  return true;
}

export function putTerminalActivity(summary: TerminalActivitySummary): void {
  const next = new Map(summaries);
  next.set(summary.terminalId, summary);
  summaries = next;
  // An answer that arrives in the terminal the user looks at is seen at once.
  seeFocusedTurn();
  emit();
}

/** The terminal the user looks at, or null when no terminal is shown (PLAN-089). */
export function setFocusedTerminal(terminalId: string | null): void {
  if (focusedTerminalId === terminalId) return;
  focusedTerminalId = terminalId;
  if (seeFocusedTurn()) emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!subscribed) {
    subscribed = true;
    onTerminalLifecycle((event) => {
      if (event.type === 'terminal-activity') putTerminalActivity(event.summary);
      if (event.type === 'removed' && summaries.has(event.sessionId)) {
        const next = new Map(summaries);
        next.delete(event.sessionId);
        summaries = next;
        if (seen.has(event.sessionId)) {
          seen = new Map(seen);
          seen.delete(event.sessionId);
        }
        emit();
      }
    });
    unwrap(api().terminals.activities()).then(
      (list) => {
        // Events that arrived meanwhile are newer than the list.
        const next = new Map(list.map((summary) => [summary.terminalId, summary]));
        for (const [id, summary] of summaries) next.set(id, summary);
        summaries = next;
        seeFocusedTurn();
        emit();
      },
      () => undefined,
    );
  }
  return () => {
    listeners.delete(listener);
  };
}

/** Selects one terminal's summary, so other terminals' changes do not re-render it. */
export function useTerminalActivity(terminalId: string): TerminalActivitySummary | undefined {
  return useSyncExternalStore(subscribe, () => summaries.get(terminalId));
}

/** The answer of the terminal the user has already seen (PLAN-089). */
export function useSeenTurn(terminalId: string): string | null {
  return useSyncExternalStore(subscribe, () => seen.get(terminalId) ?? null);
}

/** Explicit "Mark as reviewed" (never automatic). */
export async function markTerminalReviewed(terminalId: string): Promise<void> {
  putTerminalActivity(await unwrap(api().terminals.markReviewed(terminalId)));
}
