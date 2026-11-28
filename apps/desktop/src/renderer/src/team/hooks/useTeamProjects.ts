import type { TeamRequest } from '@atlas/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { onTerminalLifecycle } from '@/terminal/state/terminal-events';
import {
  applyLoad,
  EMPTY_PROJECT_DATA,
  loadProjects,
  newestFirst,
  type ProjectLoad,
  type TeamProjectData,
  type TeamProjectSource,
} from '../requests-view';

const source: TeamProjectSource = {
  requests: (projectId) => unwrap(api().teamRequests.list(projectId)),
  options: (projectId) => unwrap(api().teamRequests.options(projectId)),
  worktrees: (projectId) => unwrap(api().worktrees.list(projectId)),
};

/**
 * Team requests, leader options and worktrees of every given project (PLAN-071), loaded in
 * parallel with the per-project endpoints. Each project refreshes on its own events, and a
 * project that fails keeps its error without hiding the others.
 */
export function useTeamProjects(projectIds: readonly string[]) {
  const [data, setData] = useState<Record<string, TeamProjectData>>({});
  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  // A load only applies when it is the latest one started for its project.
  const sequence = useRef(new Map<string, number>());
  const key = projectIds.join('\n');

  const reloadMany = useCallback(async (ids: readonly string[]) => {
    if (ids.length === 0) return;
    const started = new Map(ids.map((id) => [id, (sequence.current.get(id) ?? 0) + 1]));
    for (const [id, value] of started) sequence.current.set(id, value);
    setData((current) => {
      const next = { ...current };
      for (const id of ids) {
        const entry = current[id];
        // Only a first load or a retry after a failure shows the loading state.
        if (entry === undefined || entry.error !== null) {
          next[id] = { ...(entry ?? EMPTY_PROJECT_DATA), loading: true };
        }
      }
      return next;
    });
    const loads: Record<string, ProjectLoad> = await loadProjects(source, ids);
    setData((current) => {
      const next = { ...current };
      for (const id of ids) {
        if (sequence.current.get(id) !== started.get(id) || !(id in next)) continue;
        next[id] = applyLoad(current[id], loads[id]!, errorMessage);
      }
      return next;
    });
  }, []);

  const reload = useCallback((projectId: string) => reloadMany([projectId]), [reloadMany]);

  // Load every project when the registered projects change; forget removed ones.
  useEffect(() => {
    const ids = key === '' ? [] : key.split('\n');
    const timer = setTimeout(() => {
      setData((current) =>
        Object.fromEntries(ids.map((id) => [id, current[id] ?? EMPTY_PROJECT_DATA])),
      );
      void reloadMany(ids);
    }, 0);
    return () => clearTimeout(timer);
  }, [key, reloadMany]);

  useEffect(
    () =>
      onTerminalLifecycle((event) => {
        let projectId: string | null | undefined;
        if (event.type === 'team-request') projectId = event.request.projectId;
        else if (event.type === 'team-execution') projectId = event.execution.projectId;
        else if (event.type === 'worktrees') projectId = event.projectId;
        else if (event.type === 'git') {
          // Commits and changes in a worktree change what it can merge.
          projectId = Object.entries(dataRef.current).find(([, entry]) =>
            entry.worktrees.some((tree) => tree.path === event.repositoryRoot),
          )?.[0];
        }
        if (projectId != null && projectId in dataRef.current) void reload(projectId);
      }),
    [reload],
  );

  /** Shows a request just saved or changed before its project reloads. */
  const upsert = useCallback((request: TeamRequest) => {
    setData((current) => {
      const entry = current[request.projectId];
      if (entry === undefined) return current;
      const requests = [request, ...entry.requests.filter((item) => item.id !== request.id)];
      return {
        ...current,
        [request.projectId]: { ...entry, requests: requests.sort(newestFirst) },
      };
    });
  }, []);

  return { data, reload, upsert };
}
