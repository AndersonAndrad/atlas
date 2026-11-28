import type {
  ProjectWorktreeView,
  TeamRequest,
  TeamRequestOptions,
  TeamRequestStatus,
} from '@atlas/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  applyLoad,
  EMPTY_PROJECT_DATA,
  groupRequests,
  loadProjects,
  matchesFilter,
  requestPhase,
  type TeamProjectData,
  type TeamProjectSource,
} from '../src/renderer/src/team/requests-view';

function request(overrides: Partial<TeamRequest>): TeamRequest {
  return {
    id: 'r1',
    projectId: 'p1',
    title: 'Preferences',
    context: 'Store a preference.',
    leader: { provider: 'claude', profileId: null },
    status: 'DRAFT',
    plan: null,
    answers: null,
    jobId: null,
    failure: null,
    taskId: null,
    teamExecutionId: null,
    teamStatus: null,
    worktreeId: null,
    preparation: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    analyzedAt: null,
    ...overrides,
  };
}

const options = { providers: [], profiles: [], lastLeader: null } as unknown as TeamRequestOptions;

function loaded(requests: TeamRequest[], extra: Partial<TeamProjectData> = {}): TeamProjectData {
  return { ...EMPTY_PROJECT_DATA, requests, options, loading: false, ...extra };
}

const projects = [
  { id: 'p1', name: 'Shop' },
  { id: 'p2', name: 'API' },
  { id: 'p3', name: 'Docs' },
];

describe('team request phase and filter (PLAN-071)', () => {
  it.each<[TeamRequestStatus, 'planning' | 'started']>([
    ['DRAFT', 'planning'],
    ['ANALYZING', 'planning'],
    ['PLANNED', 'planning'],
    ['ANALYSIS_FAILED', 'planning'],
    ['EXECUTED', 'started'],
  ])('%s is in the %s phase', (status, phase) => {
    expect(requestPhase({ status })).toBe(phase);
  });

  it('filters by phase', () => {
    expect(matchesFilter({ status: 'PLANNED' }, 'all')).toBe(true);
    expect(matchesFilter({ status: 'PLANNED' }, 'planning')).toBe(true);
    expect(matchesFilter({ status: 'PLANNED' }, 'running')).toBe(false);
    expect(matchesFilter({ status: 'EXECUTED' }, 'running')).toBe(true);
    expect(matchesFilter({ status: 'EXECUTED' }, 'planning')).toBe(false);
  });
});

describe('team requests grouped by project (PLAN-071)', () => {
  const data: Record<string, TeamProjectData> = {
    p1: loaded([
      request({ id: 'old', createdAt: '2026-11-01T00:00:00.000Z' }),
      request({ id: 'new', status: 'EXECUTED', createdAt: '2026-11-02T00:00:00.000Z' }),
    ]),
    p2: loaded([request({ id: 'api', projectId: 'p2', status: 'PLANNED' })], {
      worktrees: [{ id: 'w1' } as ProjectWorktreeView],
    }),
  };

  it('keeps the project order, sorts newest first and lists projects without requests', () => {
    const groups = groupRequests(projects, data, 'all');
    expect(groups.map((group) => group.projectId)).toEqual(['p1', 'p2', 'p3']);
    expect(groups[0]!.requests.map((item) => item.id)).toEqual(['new', 'old']);
    expect(groups[1]!.worktrees).toBe(1);
    // Not loaded yet: shown as loading, with no requests.
    expect(groups[2]).toMatchObject({ requests: [], total: 0, loading: true, error: null });
  });

  it('leaves out projects without a matching request when filtering', () => {
    const planning = groupRequests(projects, data, 'planning');
    expect(planning.map((group) => group.projectId)).toEqual(['p1', 'p2']);
    expect(planning[0]).toMatchObject({ total: 2 });
    expect(planning[0]!.requests.map((item) => item.id)).toEqual(['old']);
    const running = groupRequests(projects, data, 'running');
    expect(running.map((group) => group.projectId)).toEqual(['p1']);
  });

  it('keeps a project that failed visible whatever the filter', () => {
    const failed = { ...data, p3: loaded([], { error: 'Project folder not found.' }) };
    const running = groupRequests(projects, failed, 'running');
    expect(running.map((group) => group.projectId)).toEqual(['p1', 'p3']);
    expect(running[1]!.error).toBe('Project folder not found.');
  });
});

describe('loading team projects (PLAN-071)', () => {
  it('loads every project in parallel and isolates the one that fails', async () => {
    const source: TeamProjectSource = {
      requests: vi.fn(async (projectId: string) => {
        if (projectId === 'p2') throw new Error('boom');
        return [request({ projectId })];
      }),
      options: vi.fn(async () => options),
      worktrees: vi.fn(async () => []),
    };
    const loads = await loadProjects(source, ['p1', 'p2']);
    expect(loads.p1).toMatchObject({ ok: true, options, worktrees: [] });
    expect(loads.p2).toMatchObject({ ok: false });
    expect(source.options).toHaveBeenCalledTimes(2);
    expect(source.worktrees).toHaveBeenCalledWith('p2');
  });

  it('returns nothing for no projects', async () => {
    const source: TeamProjectSource = {
      requests: vi.fn(),
      options: vi.fn(),
      worktrees: vi.fn(),
    };
    await expect(loadProjects(source, [])).resolves.toEqual({});
    expect(source.requests).not.toHaveBeenCalled();
  });

  it('keeps the data already shown when a reload fails', () => {
    const previous = loaded([request({ id: 'kept' })]);
    const next = applyLoad(previous, { ok: false, error: new Error('x') }, () => 'Failed.');
    expect(next).toMatchObject({ error: 'Failed.', loading: false });
    expect(next.requests.map((item) => item.id)).toEqual(['kept']);
    expect(applyLoad(undefined, { ok: false, error: null }, () => 'Failed.')).toMatchObject({
      requests: [],
      error: 'Failed.',
      loading: false,
    });
  });

  it('replaces the data and clears the error when a reload succeeds', () => {
    const previous = loaded([], { error: 'Failed.' });
    const next = applyLoad(
      previous,
      {
        ok: true,
        requests: [
          request({ id: 'a', createdAt: '2026-11-01T00:00:00.000Z' }),
          request({ id: 'b', createdAt: '2026-11-03T00:00:00.000Z' }),
        ],
        options,
        worktrees: [],
      },
      () => 'unused',
    );
    expect(next).toMatchObject({ error: null, loading: false, options });
    expect(next.requests.map((item) => item.id)).toEqual(['b', 'a']);
  });
});
