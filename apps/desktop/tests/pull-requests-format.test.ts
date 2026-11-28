import type { HostingPullRequest, HostingPullRequestScan } from '@atlas/contracts';
import { describe, expect, it } from 'vitest';
import { filterPullRequests, pullRequestProjects } from '../src/renderer/src/hosting/format';

function pullRequest(overrides: Partial<HostingPullRequest>): HostingPullRequest {
  return {
    repositoryKey: 'github:github.com/acme/api',
    provider: 'GITHUB',
    owner: 'acme',
    name: 'api',
    projects: [{ projectId: 'p1', projectName: 'API' }],
    accountId: 'a1',
    number: 1,
    title: 'Add login',
    url: null,
    author: { login: 'bob', displayName: 'Bob Builder' },
    sourceBranch: 'feature/login',
    targetBranch: 'main',
    draft: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    reviewers: [],
    teamReviewers: [],
    relation: 'OTHER',
    ...overrides,
  };
}

describe('pull request filters (SDD-024 Task 04 Milestone B)', () => {
  const items = [
    pullRequest({}),
    pullRequest({
      number: 22,
      title: 'Fix cache',
      repositoryKey: 'github:github.com/acme/web',
      name: 'web',
      projects: [
        { projectId: 'p2', projectName: 'Web' },
        { projectId: 'p1', projectName: 'API' },
      ],
      author: { login: null, displayName: null },
      sourceBranch: 'hotfix/cache',
    }),
    pullRequest({ number: 3, projects: [{ projectId: 'p3', projectName: 'Docs' }] }),
  ];

  it('keeps everything without a filter', () => {
    expect(filterPullRequests(items, { projectId: null, text: '  ' })).toHaveLength(3);
  });

  it('filters by project, including repositories shared by several projects', () => {
    expect(
      filterPullRequests(items, { projectId: 'p1', text: '' }).map((item) => item.number),
    ).toEqual([1, 22]);
    expect(filterPullRequests(items, { projectId: 'none', text: '' })).toEqual([]);
  });

  it.each([
    ['LOGIN', [1, 3]],
    ['#22', [22]],
    ['acme/web', [22]],
    ['hotfix/', [22]],
    ['builder', [1, 3]],
    ['nothing', []],
  ])('matches "%s" in title, number, repository, branches or author', (text, numbers) => {
    expect(filterPullRequests(items, { projectId: null, text }).map((item) => item.number)).toEqual(
      numbers,
    );
  });

  it('lists the projects of the last refresh once, by name', () => {
    const scan = {
      pullRequests: [],
      repositories: [
        { projects: [{ projectId: 'p2', projectName: 'Web' }] },
        {
          projects: [
            { projectId: 'p1', projectName: 'API' },
            { projectId: 'p2', projectName: 'Web' },
          ],
        },
      ],
      repositoriesNotChecked: 0,
      fetchedAt: '2026-10-01T00:00:00.000Z',
    } as unknown as HostingPullRequestScan;
    expect(pullRequestProjects(scan).map((project) => project.projectName)).toEqual(['API', 'Web']);
    expect(pullRequestProjects(null)).toEqual([]);
  });
});
