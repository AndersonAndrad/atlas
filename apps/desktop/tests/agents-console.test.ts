import type { TeamExecution, TeamStage } from '@atlas/contracts';
import { describe, expect, it } from 'vitest';
import {
  AGENTS_LIVE_TILES_MAX,
  AGENTS_SEEN_FLAGGED_THROTTLE_MS,
  AGENTS_SEEN_THROTTLE_MS,
  attentionCount,
  liveTileKeys,
  matchesAgentsFilter,
  memberNeedsAction,
  mergeAgentExecution,
  mergeLoadedExecutions,
  minutesSince,
  shouldMarkSeen,
  teamMembers,
  teamTarget,
  teamTitle,
} from '../src/renderer/src/agents/agent-console';
import { followScale } from '../src/renderer/src/terminal/state/follow-size';

function stage(overrides: Partial<TeamStage> = {}): TeamStage {
  return {
    role: 'backend',
    provider: 'claude',
    profileId: null,
    profileName: null,
    status: 'PENDING',
    executionIds: [],
    sessionIds: [],
    terminalId: null,
    exitCode: null,
    startedAt: null,
    endedAt: null,
    changedFiles: [],
    commits: [],
    ...overrides,
  };
}

function execution(overrides: Partial<TeamExecution> = {}): TeamExecution {
  return {
    id: 'e1',
    requestId: 'r1',
    taskId: 't1',
    projectId: 'p1',
    workspacePath: null,
    status: 'RUNNING',
    pause: null,
    pauseDetail: null,
    advance: 'automatic',
    terminalGroupId: 'g1',
    stages: [stage()],
    currentStage: 0,
    complexity: 'MEDIUM',
    preflight: { requested: false, result: 'not-requested', runId: null },
    approvedAt: '2026-11-28T10:00:00.000Z',
    endedAt: null,
    reviewedAt: null,
    summary: null,
    ...overrides,
  } as TeamExecution;
}

const wave = (statuses: TeamStage['status'][], extra: Partial<TeamExecution> = {}) =>
  execution({
    stages: statuses.map((status, index) =>
      stage({ status, wave: 1, terminalId: status === 'PENDING' ? null : `t${index}` }),
    ),
    currentStage: 0,
    runningStages: statuses.map((_, index) => index),
    ...extra,
  });

describe('teamMembers', () => {
  it('shows every member of the current wave', () => {
    const members = teamMembers(wave(['RUNNING', 'RUNNING', 'PENDING']));
    expect(members.map((member) => member.stageIndex)).toEqual([0, 1, 2]);
    expect(members.every((member) => member.current)).toBe(true);
  });

  it('reads rows stored before waves from currentStage', () => {
    const old = execution({
      stages: [stage({ status: 'SUCCEEDED', terminalId: 'a' }), stage({ status: 'RUNNING' })],
      currentStage: 1,
    });
    expect(teamMembers(old).map((member) => member.stageIndex)).toEqual([1]);
  });

  it('shows the members that had a terminal once no wave is current', () => {
    const ended = execution({
      status: 'REVIEW_REQUIRED',
      stages: [stage({ status: 'SUCCEEDED', terminalId: 'a' }), stage({ status: 'SKIPPED' })],
      currentStage: null,
      runningStages: [],
    });
    const members = teamMembers(ended);
    expect(members.map((member) => member.stageIndex)).toEqual([0]);
    expect(members[0]!.current).toBe(false);
  });
});

describe('memberNeedsAction and attentionCount', () => {
  it('flags a member the Engine marked as quiet or unseen', () => {
    const team = wave(['RUNNING', 'RUNNING']);
    team.stages[1]!.attention = {
      reason: 'quiet',
      since: '2026-11-28T10:00:00Z',
      notifiedAt: null,
    };
    expect(memberNeedsAction(team, 0)).toBe(false);
    expect(memberNeedsAction(team, 1)).toBe(true);
    expect(attentionCount([team])).toBe(1);
  });

  it('flags an unsuccessful member of the current wave of a paused team', () => {
    const team = wave(['FAILED', 'SUCCEEDED'], { status: 'PAUSED', pause: 'stage-failed' });
    expect(memberNeedsAction(team, 0)).toBe(true);
    expect(memberNeedsAction(team, 1)).toBe(false);
  });

  it('does not flag a failed member while its siblings still run', () => {
    expect(memberNeedsAction(wave(['FAILED', 'RUNNING']), 0)).toBe(false);
  });

  it('does not flag a member taken as finished', () => {
    const team = wave(['UNTRACKED'], { status: 'PAUSED', pause: 'stage-untracked' });
    team.stages[0]!.acceptedAt = '2026-11-28T10:00:00Z';
    expect(memberNeedsAction(team, 0)).toBe(false);
  });

  it('never flags members of a team that is no longer active', () => {
    const team = wave(['FAILED'], { status: 'CANCELLED' });
    team.stages[0]!.attention = {
      reason: 'unseen',
      since: '2026-11-28T10:00:00Z',
      notifiedAt: null,
    };
    expect(memberNeedsAction(team, 0)).toBe(false);
    expect(attentionCount([team])).toBe(0);
  });

  it('is false for an index outside the stages', () => {
    expect(memberNeedsAction(wave(['RUNNING']), 5)).toBe(false);
  });
});

describe('matchesAgentsFilter', () => {
  it('keeps members by filter', () => {
    const team = wave(['RUNNING', 'FAILED'], { status: 'PAUSED' });
    const [running, failed] = teamMembers(team);
    expect(matchesAgentsFilter(running!, 'all')).toBe(true);
    expect(matchesAgentsFilter(running!, 'running')).toBe(true);
    expect(matchesAgentsFilter(failed!, 'running')).toBe(false);
    expect(matchesAgentsFilter(failed!, 'attention')).toBe(true);
    expect(matchesAgentsFilter(running!, 'attention')).toBe(false);
  });
});

describe('console list merge', () => {
  it('replaces a known team, also after it ended', () => {
    const list = [execution()];
    const ended = execution({ status: 'REVIEW_REQUIRED' });
    expect(mergeAgentExecution(list, ended, new Set())).toEqual([ended]);
  });

  it('adds an unknown team only while it is active and not dismissed', () => {
    expect(mergeAgentExecution([], execution({ id: 'e2' }), new Set())).toHaveLength(1);
    expect(
      mergeAgentExecution([], execution({ id: 'e2', status: 'CANCELLED' }), new Set()),
    ).toHaveLength(0);
    expect(mergeAgentExecution([], execution({ id: 'e2' }), new Set(['e2']))).toHaveLength(0);
  });

  it('keeps events that arrived before the first load, which are newer', () => {
    const loaded = [execution({ id: 'e1', status: 'RUNNING' }), execution({ id: 'e3' })];
    const events = [execution({ id: 'e1', status: 'PAUSED' }), execution({ id: 'e2' })];
    const merged = mergeLoadedExecutions(loaded, events, new Set(['e3']));
    expect(merged.map((item) => [item.id, item.status])).toEqual([
      ['e1', 'PAUSED'],
      ['e2', 'RUNNING'],
    ]);
  });
});

describe('liveTileKeys', () => {
  const order = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

  it('streams visible tiles in order, up to the limit', () => {
    const live = liveTileKeys({ order, visible: new Set(order), focused: null, expanded: null });
    expect([...live]).toEqual(order.slice(0, AGENTS_LIVE_TILES_MAX));
  });

  it('never streams hidden tiles', () => {
    const live = liveTileKeys({
      order,
      visible: new Set(['b', 'c']),
      focused: null,
      expanded: null,
    });
    expect([...live]).toEqual(['b', 'c']);
  });

  it('keeps the focused tile live first, even beyond the limit', () => {
    const live = liveTileKeys({ order, visible: new Set(order), focused: 'h', expanded: null });
    expect(live.has('h')).toBe(true);
    expect(live.size).toBe(AGENTS_LIVE_TILES_MAX);
  });

  it('streams only the expanded tile', () => {
    const live = liveTileKeys({ order, visible: new Set(order), focused: 'a', expanded: 'c' });
    expect([...live]).toEqual(['c']);
  });

  it('ignores a focused or expanded key that is no longer shown', () => {
    const live = liveTileKeys({
      order: ['a'],
      visible: new Set(),
      focused: 'gone',
      expanded: 'gone',
    });
    expect(live.size).toBe(0);
  });
});

describe('shouldMarkSeen', () => {
  it('reports at most once a minute', () => {
    expect(shouldMarkSeen(undefined, 1000, false)).toBe(true);
    expect(shouldMarkSeen(1000, 1000 + AGENTS_SEEN_THROTTLE_MS - 1, false)).toBe(false);
    expect(shouldMarkSeen(1000, 1000 + AGENTS_SEEN_THROTTLE_MS, false)).toBe(true);
  });

  it('reports a flagged member almost at once', () => {
    expect(shouldMarkSeen(1000, 1000 + AGENTS_SEEN_FLAGGED_THROTTLE_MS, true)).toBe(true);
    expect(shouldMarkSeen(1000, 1000 + AGENTS_SEEN_FLAGGED_THROTTLE_MS - 1, true)).toBe(false);
  });
});

describe('labels', () => {
  it('reads the task title from the team group name', () => {
    expect(teamTitle('ATLAS · Store preferences')).toBe('Store preferences');
    expect(teamTitle('My group')).toBe('My group');
    expect(teamTitle(undefined)).toBe('Team task');
    expect(teamTitle('ATLAS · ')).toBe('Team task');
  });

  it('counts whole minutes, at least one', () => {
    const now = Date.parse('2026-11-28T10:07:30Z');
    expect(minutesSince('2026-11-28T10:00:00Z', now)).toBe(7);
    expect(minutesSince('2026-11-28T10:07:29Z', now)).toBe(1);
    expect(minutesSince('not a date', now)).toBe(1);
  });

  it('targets the project or the workspace of a team', () => {
    expect(teamTarget(execution())).toEqual({ projectId: 'p1' });
    expect(teamTarget(execution({ projectId: null, workspacePath: '/w' }))).toEqual({
      workspacePath: '/w',
    });
  });
});

describe('followScale', () => {
  it('shrinks a larger screen to fit and never enlarges', () => {
    expect(followScale({ width: 800, height: 400 }, { width: 400, height: 400 })).toBe(0.5);
    expect(followScale({ width: 400, height: 800 }, { width: 400, height: 200 })).toBe(0.25);
    expect(followScale({ width: 200, height: 100 }, { width: 800, height: 800 })).toBe(1);
  });

  it('keeps the size when nothing can be measured', () => {
    expect(followScale({ width: 0, height: 100 }, { width: 100, height: 100 })).toBe(1);
    expect(followScale({ width: 100, height: 100 }, { width: 0, height: 0 })).toBe(1);
  });
});
