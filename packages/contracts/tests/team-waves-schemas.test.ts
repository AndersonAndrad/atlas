import { describe, expect, it } from 'vitest';
import {
  ApproveTeamPlanSchema,
  ENGINE_METHOD_PARAMS,
  NotificationActionSchema,
  TeamPreferencesSchema,
  currentWaveStages,
} from '../src/index.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const plan = (stages: unknown[]) => ({
  requestId: id(1),
  target: { projectId: id(2) },
  taskId: id(3),
  stages,
});

describe('parallel team waves (SDD-028)', () => {
  it('accepts waves 1–6 in order and refuses members of one wave apart', () => {
    const ok = ApproveTeamPlanSchema.safeParse(
      plan([
        { role: 'backend', provider: 'claude', wave: 1 },
        { role: 'frontend', provider: 'codex', wave: 1 },
        { role: 'qa', provider: 'claude' },
      ]),
    );
    expect(ok.success).toBe(true);
    for (const stages of [
      [
        { role: 'backend', provider: 'claude', wave: 1 },
        { role: 'qa', provider: 'claude' },
        { role: 'frontend', provider: 'claude', wave: 1 },
      ],
      [{ role: 'backend', provider: 'claude', wave: 7 }],
      [{ role: 'backend', provider: 'claude', wave: 1.5 }],
    ]) {
      expect(ApproveTeamPlanSchema.safeParse(plan(stages)).success).toBe(false);
    }
  });

  it('takes an optional stage index from 0 to 5 when continuing a team', () => {
    const params = ENGINE_METHOD_PARAMS['ai.continueTeamExecution'];
    const target = { projectId: id(2) };
    expect(params.safeParse([target, id(4), 'retry']).success).toBe(true);
    expect(params.safeParse([target, id(4), 'retry', 5]).success).toBe(true);
    expect(params.safeParse([target, id(4), 'retry', 6]).success).toBe(false);
    expect(params.safeParse([target, id(4), 'retry', null]).success).toBe(false);
    expect(ENGINE_METHOD_PARAMS['ai.markTeamStageSeen'].safeParse([target, id(4), 0]).success).toBe(
      true,
    );
    expect(ENGINE_METHOD_PARAMS['ai.activeTeamExecutions'].safeParse([]).success).toBe(true);
  });

  it('attaches a terminal with or without a size', () => {
    const params = ENGINE_METHOD_PARAMS['terminals.attach'];
    expect(params.safeParse([id(5), 'view', 80, 24]).success).toBe(true);
    expect(params.safeParse([id(5), 'view']).success).toBe(true);
  });

  it('bounds the attention minutes from 1 to 60', () => {
    expect(TeamPreferencesSchema.safeParse({ attentionMinutes: 1 }).success).toBe(true);
    expect(TeamPreferencesSchema.safeParse({ attentionMinutes: 60 }).success).toBe(true);
    expect(TeamPreferencesSchema.safeParse({ attentionMinutes: 0 }).success).toBe(false);
    expect(TeamPreferencesSchema.safeParse({ attentionMinutes: 61 }).success).toBe(false);
    expect(TeamPreferencesSchema.safeParse({ attentionMinutes: 5, extra: 1 }).success).toBe(false);
  });

  it('parses the Agents console notification action', () => {
    const action = { type: 'agents-console', teamExecutionId: id(6), stageIndex: 2 };
    expect(NotificationActionSchema.parse(action)).toEqual(action);
    expect(NotificationActionSchema.safeParse({ ...action, stageIndex: 6 }).success).toBe(false);
    expect(NotificationActionSchema.safeParse({ ...action, teamExecutionId: 'x' }).success).toBe(
      false,
    );
  });

  it('reads the current wave of rows stored before waves', () => {
    expect(currentWaveStages({ currentStage: 2 })).toEqual([2]);
    expect(currentWaveStages({ currentStage: null })).toEqual([]);
    expect(currentWaveStages({ currentStage: 0, runningStages: [0, 1] })).toEqual([0, 1]);
  });
});
