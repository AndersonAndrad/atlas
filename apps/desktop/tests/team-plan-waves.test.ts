import type { TeamLeaderPlan, TeamPlanAgent, TeamRole } from '@atlas/contracts';
import { describe, expect, it } from 'vitest';
import { parseAttentionMinutes } from '../src/renderer/src/team/attention-minutes';
import {
  WAVE_ALONE,
  WAVE_CHOICES,
  checkPlanWaves,
  parseWaveValue,
  waveValue,
} from '../src/renderer/src/team/plan-waves';

function agent(key: string, role: TeamRole, files: string[], wave: number | null): TeamPlanAgent {
  return {
    key,
    role,
    reason: 'why',
    brief: 'do it',
    tasks: [{ title: `${key} task`, objective: 'o', acceptanceCriteria: [], files }],
    wave,
  };
}

function plan(agents: TeamPlanAgent[]): TeamLeaderPlan {
  return { summary: 's', agents, risks: [], questions: [], warnings: [] };
}

const leader = plan([
  agent('agent-1', 'backend', ['api.ts'], 1),
  agent('agent-2', 'frontend', ['view.tsx'], 1),
  agent('agent-3', 'qa', ['e2e.ts'], null),
]);
const all = new Set(['agent-1', 'agent-2', 'agent-3']);

describe('wave select values', () => {
  it('lists Alone and waves 1 to 6', () => {
    expect(WAVE_CHOICES).toEqual([WAVE_ALONE, '1', '2', '3', '4', '5', '6']);
  });

  it('round-trips values and refuses anything else', () => {
    expect(waveValue(null)).toBe(WAVE_ALONE);
    expect(waveValue(undefined)).toBe(WAVE_ALONE);
    expect(waveValue(2)).toBe('2');
    expect(parseWaveValue('2')).toBe(2);
    expect(parseWaveValue(WAVE_ALONE)).toBeNull();
    expect(parseWaveValue('7')).toBeNull();
    expect(parseWaveValue('1.5')).toBeNull();
  });
});

describe('checkPlanWaves', () => {
  it("keeps the leader's waves when the user chose none", () => {
    const check = checkPlanWaves(leader, all, {});
    expect(check).toEqual({ waves: [1, 1, null], ordered: true, overlaps: [], parallel: true });
  });

  it("applies the user's choice over the leader's", () => {
    const check = checkPlanWaves(leader, all, { 'agent-2': null });
    expect(check.waves).toEqual([1, null, null]);
    expect(check.parallel).toBe(false);
  });

  it('reports waves out of order', () => {
    const check = checkPlanWaves(leader, all, { 'agent-1': 2, 'agent-2': 1 });
    expect(check.ordered).toBe(false);
    expect(check.overlaps).toEqual([]);
  });

  it('reports a wave split by an agent of another wave', () => {
    expect(checkPlanWaves(leader, all, { 'agent-2': null, 'agent-3': 1 }).ordered).toBe(false);
  });

  it('reports agents of one wave that name the same files', () => {
    const overlapping = plan([
      agent('agent-1', 'backend', ['shared.ts'], 1),
      agent('agent-2', 'frontend', ['shared.ts'], 1),
    ]);
    const check = checkPlanWaves(overlapping, new Set(['agent-1', 'agent-2']), {});
    expect(check.overlaps).toEqual([
      'Agents Backend Engineer and Frontend Engineer name the same files. Put them in different waves.',
    ]);
  });

  it('counts the files of left-out agents with the agent that takes their tasks', () => {
    const withMoved = plan([
      agent('agent-1', 'backend', ['api.ts'], null),
      agent('agent-2', 'architect', ['view.tsx'], null),
      agent('agent-3', 'frontend', ['view.tsx'], null),
    ]);
    const check = checkPlanWaves(withMoved, new Set(['agent-1', 'agent-3']), {
      'agent-1': 1,
      'agent-3': 1,
    });
    // agent-2 is left out: its view.tsx task moves to agent-1, which now overlaps agent-3.
    expect(check.waves).toEqual([1, 1]);
    expect(check.overlaps).toHaveLength(1);
  });
});

describe('parseAttentionMinutes', () => {
  it('accepts whole minutes from 1 to 60', () => {
    expect(parseAttentionMinutes('1')).toEqual({ minutes: 1 });
    expect(parseAttentionMinutes(' 60 ')).toEqual({ minutes: 60 });
  });

  it('explains empty, fractional, negative and out-of-range values', () => {
    expect(parseAttentionMinutes('')).toEqual({ error: 'Enter a number of minutes from 1 to 60.' });
    expect(parseAttentionMinutes('2.5')).toEqual({ error: 'Use whole minutes, from 1 to 60.' });
    expect(parseAttentionMinutes('-1')).toEqual({ error: 'Use whole minutes, from 1 to 60.' });
    expect(parseAttentionMinutes('0')).toEqual({ error: 'Choose from 1 to 60 minutes.' });
    expect(parseAttentionMinutes('61')).toEqual({ error: 'Choose from 1 to 60 minutes.' });
    expect(parseAttentionMinutes('1e2')).toEqual({ error: 'Use whole minutes, from 1 to 60.' });
  });
});
