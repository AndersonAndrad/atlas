import type {
  AiProvider,
  TeamExecutionStatus,
  TeamRequestOptions,
  TeamRequestStatus,
} from '@atlas/contracts';

export const PROVIDER_LABELS: Record<AiProvider, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

export const REQUEST_STATUS_LABELS: Record<TeamRequestStatus, string> = {
  DRAFT: 'Draft',
  ANALYZING: 'Planning',
  PLANNED: 'Plan ready',
  ANALYSIS_FAILED: 'No plan',
  EXECUTED: 'Team started',
};

export const TEAM_STATUS_LABELS: Record<TeamExecutionStatus, string> = {
  RUNNING: 'Team running',
  PAUSED: 'Team paused',
  CHECKING: 'Checking',
  REVIEW_REQUIRED: 'Ready for review',
  CANCELLED: 'Team cancelled',
};

/** One AI instance: a provider with an account profile, or the CLI's own configuration. */
export interface Instance {
  provider: AiProvider;
  profileId: string | null;
}

export const instanceValue = (instance: Instance) =>
  `${instance.provider}:${instance.profileId ?? 'default'}`;

export function parseInstance(value: string): Instance {
  const [provider, profile] = value.split(':') as [AiProvider, string];
  return { provider, profileId: profile === 'default' ? null : profile };
}

/** The instances a select offers: each available provider's default and its accounts. */
export function instanceOptions(
  options: TeamRequestOptions | null,
): { value: string; label: string; disabled: boolean }[] {
  if (options === null) return [];
  return options.providers.flatMap(({ provider, available }) => [
    {
      value: instanceValue({ provider, profileId: null }),
      label: `${PROVIDER_LABELS[provider]} · default account`,
      disabled: !available,
    },
    ...options.profiles
      .filter((profile) => profile.provider === provider)
      .map((profile) => ({
        value: instanceValue({ provider, profileId: profile.id }),
        label: `${PROVIDER_LABELS[provider]} · ${profile.displayName}${
          profile.limited
            ? ' (limited)'
            : profile.usedPercent === null
              ? ''
              : ` (${Math.round(profile.usedPercent)}% used)`
        }`,
        disabled: !available,
      })),
  ]);
}
