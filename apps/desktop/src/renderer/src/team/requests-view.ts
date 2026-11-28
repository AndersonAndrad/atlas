import type {
  ProjectWorktreeView,
  TeamRequest,
  TeamRequestOptions,
  TeamRequestStatus,
} from '@atlas/contracts';

/**
 * The phase a request is in (PLAN-071): still being planned, or its team was started. The
 * detailed status (Draft, Plan ready, Team running…) is shown next to it.
 */
export type TeamRequestPhase = 'planning' | 'started';

export const REQUEST_PHASE_LABELS: Record<TeamRequestPhase, string> = {
  planning: 'Planning',
  started: 'Started',
};

const PHASE_OF_STATUS: Record<TeamRequestStatus, TeamRequestPhase> = {
  DRAFT: 'planning',
  ANALYZING: 'planning',
  PLANNED: 'planning',
  ANALYSIS_FAILED: 'planning',
  EXECUTED: 'started',
};

export function requestPhase(request: Pick<TeamRequest, 'status'>): TeamRequestPhase {
  return PHASE_OF_STATUS[request.status];
}

export const REQUEST_FILTERS = ['all', 'planning', 'running'] as const;
export type TeamRequestFilter = (typeof REQUEST_FILTERS)[number];

export const REQUEST_FILTER_LABELS: Record<TeamRequestFilter, string> = {
  all: 'All',
  planning: 'Planning',
  running: 'Running',
};

export function matchesFilter(
  request: Pick<TeamRequest, 'status'>,
  filter: TeamRequestFilter,
): boolean {
  if (filter === 'all') return true;
  return requestPhase(request) === (filter === 'planning' ? 'planning' : 'started');
}

/** What the AI Team screen knows about one project. */
export interface TeamProjectData {
  requests: TeamRequest[];
  options: TeamRequestOptions | null;
  worktrees: ProjectWorktreeView[];
  /** Safe message of the last failed load; the previous data is kept. */
  error: string | null;
  loading: boolean;
}

export const EMPTY_PROJECT_DATA: TeamProjectData = {
  requests: [],
  options: null,
  worktrees: [],
  error: null,
  loading: true,
};

export interface TeamProjectGroup {
  projectId: string;
  projectName: string;
  /** Requests that match the filter, newest first. */
  requests: TeamRequest[];
  /** All requests of the project, whatever the filter. */
  total: number;
  worktrees: number;
  error: string | null;
  loading: boolean;
}

export const newestFirst = (a: TeamRequest, b: TeamRequest) =>
  b.createdAt.localeCompare(a.createdAt);

/**
 * One group per project, in the order of the registered projects. With a filter other than
 * "all", projects without a matching request are left out unless they failed to load, so the
 * error stays visible.
 */
export function groupRequests(
  projects: readonly { id: string; name: string }[],
  data: Readonly<Record<string, TeamProjectData | undefined>>,
  filter: TeamRequestFilter,
): TeamProjectGroup[] {
  return projects.flatMap((project) => {
    const entry = data[project.id] ?? EMPTY_PROJECT_DATA;
    const requests = entry.requests
      .filter((request) => matchesFilter(request, filter))
      .sort(newestFirst);
    if (filter !== 'all' && requests.length === 0 && entry.error === null) return [];
    return [
      {
        projectId: project.id,
        projectName: project.name,
        requests,
        total: entry.requests.length,
        worktrees: entry.worktrees.length,
        error: entry.error,
        loading: entry.loading,
      },
    ];
  });
}

export type ProjectLoad =
  | {
      ok: true;
      requests: TeamRequest[];
      options: TeamRequestOptions;
      worktrees: ProjectWorktreeView[];
    }
  | { ok: false; error: unknown };

export interface TeamProjectSource {
  requests: (projectId: string) => Promise<TeamRequest[]>;
  options: (projectId: string) => Promise<TeamRequestOptions>;
  worktrees: (projectId: string) => Promise<ProjectWorktreeView[]>;
}

/** Loads one project's requests, leader options and worktrees together. */
export async function loadProject(
  source: TeamProjectSource,
  projectId: string,
): Promise<ProjectLoad> {
  try {
    const [requests, options, worktrees] = await Promise.all([
      source.requests(projectId),
      source.options(projectId),
      source.worktrees(projectId),
    ]);
    return { ok: true, requests, options, worktrees };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Loads every project in parallel; a project that fails does not stop the others. */
export async function loadProjects(
  source: TeamProjectSource,
  projectIds: readonly string[],
): Promise<Record<string, ProjectLoad>> {
  const loads = await Promise.all(projectIds.map((id) => loadProject(source, id)));
  return Object.fromEntries(projectIds.map((id, index) => [id, loads[index]!]));
}

/** The next state of a project after a load; a failure keeps the data already shown. */
export function applyLoad(
  previous: TeamProjectData | undefined,
  load: ProjectLoad,
  describe: (error: unknown) => string,
): TeamProjectData {
  if (load.ok) {
    return {
      requests: [...load.requests].sort(newestFirst),
      options: load.options,
      worktrees: load.worktrees,
      error: null,
      loading: false,
    };
  }
  return { ...(previous ?? EMPTY_PROJECT_DATA), error: describe(load.error), loading: false };
}
