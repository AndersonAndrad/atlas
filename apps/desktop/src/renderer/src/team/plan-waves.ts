import { keepAgents, waveOverlaps } from '@atlas/context';
import {
  TEAM_ROLE_LABELS,
  TEAM_WAVE_MAX,
  teamWaves,
  wavesAreContiguous,
  type TeamLeaderPlan,
} from '@atlas/contracts';

// The user's grouping of AI Team agents into waves before running them (SDD-028 A). The Engine
// checks the same rules when the team is run; this only explains them while choosing.

/** Values of the wave select: "alone" or a wave number. */
export const WAVE_ALONE = 'alone';
export const WAVE_CHOICES: readonly string[] = [
  WAVE_ALONE,
  ...Array.from({ length: TEAM_WAVE_MAX }, (_, index) => String(index + 1)),
];

export function waveValue(wave: number | null | undefined): string {
  return wave == null ? WAVE_ALONE : String(wave);
}

export function parseWaveValue(value: string): number | null {
  if (value === WAVE_ALONE) return null;
  const wave = Number(value);
  return Number.isInteger(wave) && wave >= 1 && wave <= TEAM_WAVE_MAX ? wave : null;
}

export interface PlanWaveCheck {
  /** The kept agents' waves, in plan order. */
  waves: (number | null)[];
  /** Waves are in order and each wave's agents are next to each other. */
  ordered: boolean;
  /** Messages about agents of one wave that name the same files (after left-out agents). */
  overlaps: string[];
  /** Whether any wave has more than one agent, i.e. some agents work at the same time. */
  parallel: boolean;
}

/**
 * Checks the waves of the agents the user keeps, with the tasks of left-out agents moved to
 * kept ones as the Engine will do.
 */
export function checkPlanWaves(
  plan: TeamLeaderPlan,
  keptKeys: ReadonlySet<string>,
  chosen: Readonly<Record<string, number | null>>,
): PlanWaveCheck {
  const agents = keepAgents(
    plan,
    plan.agents.filter((agent) => keptKeys.has(agent.key)).map((agent) => agent.key),
  );
  const waves = agents.map((agent) =>
    agent.key in chosen ? chosen[agent.key]! : (agent.wave ?? null),
  );
  const ordered = wavesAreContiguous(waves);
  const overlaps = ordered
    ? waveOverlaps(
        agents.map((agent, index) => ({
          wave: waves[index],
          files: agent.tasks.flatMap((task) => task.files),
        })),
      ).map(
        ([a, b]) =>
          `Agents ${TEAM_ROLE_LABELS[agents[a]!.role]} and ${TEAM_ROLE_LABELS[agents[b]!.role]} name the same files. Put them in different waves.`,
      )
    : [];
  const parallel = teamWaves(waves.map((wave) => ({ wave }))).some((group) => group.length > 1);
  return { waves, ordered, overlaps, parallel };
}
