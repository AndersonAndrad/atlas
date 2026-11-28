import type {
  HostingAccessState,
  HostingAccountState,
  HostingAssignment,
  HostingProjectRef,
  HostingProvider,
  HostingPullRequest,
  HostingPullRequestRelation,
  HostingPullRequestRepositoryState,
  HostingPullRequestScan,
  HostingRemoteKind,
} from '@atlas/contracts';

export const PROVIDER_LABELS: Record<HostingProvider, string> = {
  GITHUB: 'GitHub',
  BITBUCKET: 'Bitbucket',
};

export const ACCOUNT_STATE_LABELS: Record<HostingAccountState, string> = {
  UNVERIFIED: 'Not tested',
  CONNECTED: 'Connected',
  NO_CREDENTIAL: 'No token',
  INVALID_CREDENTIALS: 'Token rejected',
  PERMISSION_DENIED: 'Missing permission',
  RATE_LIMITED: 'Rate limited',
  UNREACHABLE: 'Unreachable',
  ERROR: 'Error',
};

/** Badge tone of an account state: good, neutral or a problem to fix. */
export function accountStateTone(state: HostingAccountState): 'ok' | 'muted' | 'problem' {
  if (state === 'CONNECTED') return 'ok';
  if (state === 'UNVERIFIED') return 'muted';
  return 'problem';
}

export const REMOTE_KIND_LABELS: Record<HostingRemoteKind, string> = {
  SUPPORTED: 'Supported',
  UNRESOLVED_ALIAS: 'Unknown SSH alias',
  UNSUPPORTED_HOST: 'Other host',
  INVALID_URL: 'Not a hosted repository',
};

export const ASSIGNMENT_LABELS: Record<HostingAssignment, string> = {
  MANUAL: 'Chosen by you',
  SSH_ALIAS: 'From its SSH alias',
  ONLY_ACCOUNT: 'Only account',
  ACCESS_CHECK: 'Only account with access',
};

export const ACCESS_LABELS: Record<HostingAccessState, string> = {
  UNKNOWN: 'Not checked',
  ACCESSIBLE: 'Accessible',
  NOT_FOUND: 'No access',
  ERROR: 'Check failed',
};

/** What each provider's token needs (PLAN-059 Q3); shown where the token is entered. */
export const TOKEN_HELP: Record<HostingProvider, string> = {
  GITHUB:
    'A fine-grained personal access token with read-only "Pull requests" and "Metadata" for the repositories, or a classic token with the repo scope.',
  BITBUCKET:
    'An Atlassian API token with scopes for Bitbucket: read:user, read:repository and read:pullrequest. App passwords no longer work.',
};

/** Aliases typed as a comma- or space-separated list. */
export function parseAliases(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((alias) => alias.trim())
    .filter((alias) => alias !== '');
}

export const PULL_REQUEST_REPOSITORY_STATE_LABELS: Record<
  HostingPullRequestRepositoryState,
  string
> = {
  LOADED: 'Loaded',
  NO_ACCOUNT: 'No account',
  AMBIGUOUS: 'Account not chosen',
  NO_CREDENTIAL: 'No token',
  NOT_FOUND: 'No access',
  INVALID_CREDENTIALS: 'Token rejected',
  PERMISSION_DENIED: 'Missing permission',
  RATE_LIMITED: 'Rate limited',
  UNREACHABLE: 'Unreachable',
  ERROR: 'Error',
  NOT_ASKED: 'Not asked',
};

/** The dashboard groups, in the order shown (PLAN-062 Q2). */
export const PULL_REQUEST_GROUPS: { relation: HostingPullRequestRelation; title: string }[] = [
  { relation: 'REVIEW_REQUESTED', title: 'Waiting for my review' },
  { relation: 'AUTHORED', title: 'Mine' },
  { relation: 'OTHER', title: 'Other open' },
];

export interface PullRequestFilter {
  /** A registered project id, or null for every project. */
  projectId: string | null;
  /** Matched against title, number, repository, branches and author, ignoring case. */
  text: string;
}

/** The pull requests the filter keeps; no network access. */
export function filterPullRequests(
  pullRequests: HostingPullRequest[],
  filter: PullRequestFilter,
): HostingPullRequest[] {
  const needle = filter.text.trim().toLowerCase();
  return pullRequests.filter((pullRequest) => {
    if (
      filter.projectId !== null &&
      !pullRequest.projects.some((project) => project.projectId === filter.projectId)
    ) {
      return false;
    }
    if (needle === '') return true;
    return [
      pullRequest.title,
      `#${pullRequest.number}`,
      `${pullRequest.owner}/${pullRequest.name}`,
      pullRequest.sourceBranch,
      pullRequest.targetBranch,
      pullRequest.author.login ?? '',
      pullRequest.author.displayName ?? '',
    ].some((value) => value.toLowerCase().includes(needle));
  });
}

/** Every project that has a repository in the last refresh, by name. */
export function pullRequestProjects(scan: HostingPullRequestScan | null): HostingProjectRef[] {
  const projects = new Map<string, HostingProjectRef>();
  for (const repository of scan?.repositories ?? []) {
    for (const project of repository.projects) projects.set(project.projectId, project);
  }
  return [...projects.values()].sort((a, b) => a.projectName.localeCompare(b.projectName));
}
