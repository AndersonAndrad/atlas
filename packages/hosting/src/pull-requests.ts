import type {
  HostingProjectRef,
  HostingPullRequest,
  HostingPullRequestPerson,
  HostingPullRequestRelation,
  HostingRemote,
} from '@atlas/contracts';
import type { HostingApiPerson, HostingApiPullRequest } from './ports.js';

/** Who the account is at the provider, as the last verification answered. */
export interface HostingIdentity {
  userId: string | null;
  login: string;
}

/** A repository to read, with every project whose remotes reach it. */
export interface PullRequestTarget {
  remote: HostingRemote & { repositoryKey: string; owner: string; name: string };
  projects: HostingProjectRef[];
}

/**
 * The supported repositories of the scan, once each (FR-004 identity), sorted by key. The
 * account comes from the first remote that has one, so a manual choice on any remote of
 * the repository is honoured.
 */
export function pullRequestTargets(
  remotes: HostingRemote[],
  projectId: string | undefined,
): PullRequestTarget[] {
  const targets = new Map<string, PullRequestTarget>();
  for (const remote of remotes) {
    if (remote.kind !== 'SUPPORTED' || remote.removed) continue;
    if (remote.repositoryKey === null || remote.owner === null || remote.name === null) continue;
    if (projectId !== undefined && remote.projectId !== projectId) continue;
    const typed = remote as PullRequestTarget['remote'];
    const target = targets.get(remote.repositoryKey);
    if (target === undefined) {
      targets.set(remote.repositoryKey, {
        remote: typed,
        projects: [{ projectId: remote.projectId, projectName: remote.projectName }],
      });
      continue;
    }
    if (target.remote.accountId === null && remote.accountId !== null) target.remote = typed;
    if (!target.projects.some((project) => project.projectId === remote.projectId)) {
      target.projects.push({ projectId: remote.projectId, projectName: remote.projectName });
    }
  }
  return [...targets.values()].sort((a, b) =>
    a.remote.repositoryKey.localeCompare(b.remote.repositoryKey),
  );
}

/** Same person: by the provider's stable id when both have it, otherwise by login. */
export function samePerson(identity: HostingIdentity, person: HostingApiPerson): boolean {
  if (identity.userId !== null && person.id !== null) return identity.userId === person.id;
  return person.login !== null && person.login.toLowerCase() === identity.login.toLowerCase();
}

/** A pending review request wins over authorship: it is what needs the user now. */
export function pullRequestRelation(
  identity: HostingIdentity | null,
  pullRequest: HostingApiPullRequest,
): HostingPullRequestRelation {
  if (identity === null) return 'OTHER';
  if (pullRequest.reviewers.some((reviewer) => samePerson(identity, reviewer))) {
    return 'REVIEW_REQUESTED';
  }
  return samePerson(identity, pullRequest.author) ? 'AUTHORED' : 'OTHER';
}

const toPerson = (person: HostingApiPerson): HostingPullRequestPerson => ({
  login: person.login,
  displayName: person.displayName,
});

export function toPullRequest(
  target: PullRequestTarget,
  accountId: string,
  identity: HostingIdentity | null,
  item: HostingApiPullRequest,
): HostingPullRequest {
  const { remote } = target;
  return {
    repositoryKey: remote.repositoryKey,
    provider: remote.provider!,
    owner: remote.owner,
    name: remote.name,
    projects: target.projects,
    accountId,
    number: item.number,
    title: item.title,
    url: item.url,
    author: toPerson(item.author),
    sourceBranch: item.sourceBranch,
    targetBranch: item.targetBranch,
    draft: item.draft,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    reviewers: item.reviewers.map(toPerson),
    teamReviewers: item.teamReviewers,
    relation: pullRequestRelation(identity, item),
  };
}
