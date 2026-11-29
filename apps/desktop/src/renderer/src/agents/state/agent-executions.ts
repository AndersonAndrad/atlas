import type { TeamExecution } from '@atlas/contracts';
import { useSyncExternalStore } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { onTerminalLifecycle } from '@/terminal/state/terminal-events';
import {
  attentionCount,
  isActiveTeam,
  mergeAgentExecution,
  mergeLoadedExecutions,
  shouldMarkSeen,
  memberKey,
  teamTarget,
} from '../agent-console';

/**
 * Team executions shown by the Agents console and counted on the sidebar (SDD-028 C): loaded
 * once when first needed, then kept current by `team-execution` events, like the terminal
 * activity store. Teams that end stay listed until the user dismisses them.
 */
export interface AgentExecutionsState {
  executions: readonly TeamExecution[];
  loading: boolean;
  error: string | null;
}

let state: AgentExecutionsState = { executions: [], loading: true, error: null };
const dismissed = new Set<string>();
let subscribed = false;
const listeners = new Set<() => void>();

function set(next: Partial<AgentExecutionsState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** Loads the active teams again (first use, Engine restart, "Try again"). */
export async function reloadAgentExecutions(): Promise<void> {
  set({ loading: true, error: null });
  try {
    const loaded = await unwrap(api().ai.activeTeamExecutions());
    set({
      executions: mergeLoadedExecutions(loaded, state.executions, dismissed),
      loading: false,
    });
  } catch (caught) {
    set({ loading: false, error: errorMessage(caught) });
  }
}

/** Applies a newer state of an execution, e.g. the answer of an action. */
export function putAgentExecution(execution: TeamExecution): void {
  set({ executions: mergeAgentExecution(state.executions, execution, dismissed) });
}

/** Removes an ended team from the console; an active team cannot be dismissed. */
export function dismissAgentExecution(id: string): void {
  const execution = state.executions.find((item) => item.id === id);
  if (execution === undefined || isActiveTeam(execution)) return;
  dismissed.add(id);
  set({ executions: state.executions.filter((item) => item.id !== id) });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!subscribed) {
    subscribed = true;
    onTerminalLifecycle((event) => {
      if (event.type === 'team-execution') putAgentExecution(event.execution);
    });
    api().app.onEngineRestarted(() => void reloadAgentExecutions());
    void reloadAgentExecutions();
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useAgentExecutions(): AgentExecutionsState {
  return useSyncExternalStore(subscribe, () => state);
}

/** Members that need action, for the sidebar entry. */
export function useAgentsAttentionCount(): number {
  return useSyncExternalStore(subscribe, () => attentionCount(state.executions));
}

/** The team member that runs in a terminal, if any (used by the Terminals view). */
export function useAgentMemberOfTerminal(
  terminalId: string,
): { execution: TeamExecution; stageIndex: number } | null {
  const executions = useSyncExternalStore(subscribe, () => state.executions);
  for (const execution of executions) {
    const stageIndex = execution.stages.findIndex((stage) => stage.terminalId === terminalId);
    if (stageIndex !== -1) return { execution, stageIndex };
  }
  return null;
}

const seenReports = new Map<string, number>();

/**
 * Tells the Engine the user opened a member (SDD-028 B), at most once a minute per member
 * unless it is flagged. Failures are ignored: seeing a member is a hint, not an action.
 */
export function reportMemberSeen(execution: TeamExecution, stageIndex: number): void {
  if (!isActiveTeam(execution)) return;
  const stage = execution.stages[stageIndex];
  if (stage === undefined) return;
  const key = memberKey(execution.id, stageIndex);
  const now = Date.now();
  if (!shouldMarkSeen(seenReports.get(key), now, (stage.attention ?? null) !== null)) return;
  seenReports.set(key, now);
  unwrap(api().ai.markTeamStageSeen(teamTarget(execution), execution.id, stageIndex)).then(
    putAgentExecution,
    () => undefined,
  );
}
