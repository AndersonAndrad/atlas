import {
  ACTIVE_TEAM_EXECUTION_STATUSES,
  currentWaveStages,
  type ContextTarget,
  type TeamExecution,
  type TeamStage,
  type TeamStageStatus,
} from '@atlas/contracts';

// Pure rules of the Agents console (SDD-028 section C), kept apart from React so they can be
// tested: which members are shown, which need action, which tiles stream live.

/** At most this many tiles stream live output at once (SDD-028 Q5). */
export const AGENTS_LIVE_TILES_MAX = 6;
/** A member is marked as seen at most once a minute, unless it is flagged (SDD-028 B). */
export const AGENTS_SEEN_THROTTLE_MS = 60_000;
/** A flagged member is reported at once, but repeated focus events still wait this long. */
export const AGENTS_SEEN_FLAGGED_THROTTLE_MS = 2_000;
/** The team terminal group is named "ATLAS · <task title>" by the Engine. */
const TEAM_GROUP_PREFIX = 'ATLAS · ';

export type AgentsFilter = 'all' | 'attention' | 'running';

/** Ended without success: a decision of the user is needed while the team waits for it. */
const UNSUCCESSFUL: readonly TeamStageStatus[] = ['FAILED', 'UNTRACKED', 'INTERRUPTED'];

export interface AgentMember {
  execution: TeamExecution;
  stageIndex: number;
  stage: TeamStage;
  /** In the current wave (running, ended or waiting). */
  current: boolean;
  needsAction: boolean;
}

export function isActiveTeam(execution: TeamExecution): boolean {
  return ACTIVE_TEAM_EXECUTION_STATUSES.includes(execution.status);
}

export function teamTarget(execution: TeamExecution): ContextTarget {
  return execution.projectId !== null
    ? { projectId: execution.projectId }
    : { workspacePath: execution.workspacePath! };
}

/** Stable key of a member across updates of its execution. */
export function memberKey(executionId: string, stageIndex: number): string {
  return `${executionId}:${stageIndex}`;
}

/**
 * A member needs action when the Engine flagged it (quiet or unseen for N minutes), or when its
 * paused team waits for a decision about it (failed, untracked or interrupted member).
 */
export function memberNeedsAction(execution: TeamExecution, stageIndex: number): boolean {
  const stage = execution.stages[stageIndex];
  if (stage === undefined || !isActiveTeam(execution)) return false;
  if ((stage.attention ?? null) !== null) return true;
  return (
    execution.status === 'PAUSED' &&
    currentWaveStages(execution).includes(stageIndex) &&
    UNSUCCESSFUL.includes(stage.status) &&
    (stage.acceptedAt ?? null) === null
  );
}

/**
 * The members shown as tiles: the current wave, or, when no wave is current (the team ended
 * or runs Preflight), every member that opened a terminal.
 */
export function teamMembers(execution: TeamExecution): AgentMember[] {
  const wave = currentWaveStages(execution);
  const indexes =
    wave.length > 0
      ? wave
      : execution.stages.flatMap((stage, index) => (stage.terminalId === null ? [] : [index]));
  return indexes
    .filter((index) => execution.stages[index] !== undefined)
    .map((index) => ({
      execution,
      stageIndex: index,
      stage: execution.stages[index]!,
      current: wave.includes(index),
      needsAction: memberNeedsAction(execution, index),
    }));
}

export function matchesAgentsFilter(member: AgentMember, filter: AgentsFilter): boolean {
  if (filter === 'attention') return member.needsAction;
  if (filter === 'running') return member.stage.status === 'RUNNING';
  return true;
}

/** Members that need action across the active teams: the count on the sidebar entry. */
export function attentionCount(executions: readonly TeamExecution[]): number {
  let count = 0;
  for (const execution of executions) {
    execution.stages.forEach((_, index) => {
      if (memberNeedsAction(execution, index)) count++;
    });
  }
  return count;
}

/**
 * Applies a `team-execution` event to the console list. A known team is replaced (it stays
 * listed after it ends, until dismissed); an unknown team is added only while active, so
 * changes to old teams reviewed elsewhere do not appear here.
 */
export function mergeAgentExecution(
  list: readonly TeamExecution[],
  execution: TeamExecution,
  dismissed: ReadonlySet<string>,
): TeamExecution[] {
  const index = list.findIndex((item) => item.id === execution.id);
  if (index !== -1) {
    const next = [...list];
    next[index] = execution;
    return next;
  }
  if (!isActiveTeam(execution) || dismissed.has(execution.id)) return [...list];
  return [...list, execution];
}

/** The first load, merged with events that arrived meanwhile (those are newer). */
export function mergeLoadedExecutions(
  loaded: readonly TeamExecution[],
  current: readonly TeamExecution[],
  dismissed: ReadonlySet<string>,
): TeamExecution[] {
  const result = loaded.filter((item) => !dismissed.has(item.id));
  for (const execution of current) {
    const index = result.findIndex((item) => item.id === execution.id);
    if (index === -1) result.push(execution);
    else result[index] = execution;
  }
  return result;
}

/**
 * The tiles that stream live output (SDD-028 Q5): only the expanded tile while one is; else the
 * focused tile first, then visible tiles in display order, up to the limit.
 */
export function liveTileKeys(input: {
  order: readonly string[];
  visible: ReadonlySet<string>;
  focused: string | null;
  expanded: string | null;
  max?: number;
}): Set<string> {
  const max = input.max ?? AGENTS_LIVE_TILES_MAX;
  if (input.expanded !== null && input.order.includes(input.expanded)) {
    return new Set([input.expanded]);
  }
  const live = new Set<string>();
  if (input.focused !== null && input.order.includes(input.focused)) live.add(input.focused);
  for (const key of input.order) {
    if (live.size >= max) break;
    if (input.visible.has(key)) live.add(key);
  }
  return live;
}

/** Whether opening a member should be reported now (a flagged member almost at once). */
export function shouldMarkSeen(
  lastReportedAt: number | undefined,
  now: number,
  flagged: boolean,
): boolean {
  if (lastReportedAt === undefined) return true;
  const wait = flagged ? AGENTS_SEEN_FLAGGED_THROTTLE_MS : AGENTS_SEEN_THROTTLE_MS;
  return now - lastReportedAt >= wait;
}

/** The task title from the team's terminal group name, when it still exists. */
export function teamTitle(groupName: string | null | undefined): string {
  if (!groupName) return 'Team task';
  return groupName.startsWith(TEAM_GROUP_PREFIX)
    ? groupName.slice(TEAM_GROUP_PREFIX.length) || 'Team task'
    : groupName;
}

/** Whole minutes since an ISO time, at least 1 (for "needs action for N min"). */
export function minutesSince(iso: string, now: number): number {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return 1;
  return Math.max(1, Math.floor((now - time) / 60_000));
}
