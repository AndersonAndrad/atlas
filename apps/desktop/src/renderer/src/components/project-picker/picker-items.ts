import type { GitRepositoryEntry } from '@atlas/contracts';
import { filterByName } from '@/terminal/state/project-navigation';
import type { ProjectDetails } from '@/types';

/** Heading of the projects listed by default. */
export const PROJECTS_SECTION = 'Projects';
export const RECENT_SECTION = 'Recently opened';

/** One choice of a project picker (PLAN-085). */
export interface PickerItem {
  /** Handed back when the item is chosen. */
  value: string;
  label: string;
  /** Project it stands for, so it can be listed under "Recently opened". */
  projectId?: string;
  /** Heading it is listed under; `Projects` when omitted. */
  section?: string;
  /** Listed first, without a heading, such as "All projects" in a filter. */
  pinned?: boolean;
  detail?: string;
  disabled?: boolean;
  /** Icon name; a folder when omitted. */
  icon?: PickerIcon;
}

export type PickerIcon = 'folder' | 'folder-open' | 'repository' | 'all' | 'global' | 'none';

export interface PickerSectionItems {
  label: string;
  /** True for the "Recently opened" section, shown with a history icon. */
  recent: boolean;
  items: PickerItem[];
}

/**
 * Sections of a project picker. Without a query: pinned items, then the recently opened
 * projects (most recent first), then each section in the order its first item appears,
 * without the recent ones. With a query: the matching items of every section, recent ones
 * back in their own section, best matches first as in the command palette.
 */
export function pickerSections(
  items: readonly PickerItem[],
  query: string,
  recentProjectIds: readonly string[],
): PickerSectionItems[] {
  const searching = query.trim() !== '';
  const visible = searching ? filterByName(items, query, (item) => item.label) : [...items];
  const pinned = visible.filter((item) => item.pinned === true);
  const rest = visible.filter((item) => item.pinned !== true);

  const recent = searching
    ? []
    : recentProjectIds
        .map((id) => rest.find((item) => item.projectId === id))
        .filter((item): item is PickerItem => item !== undefined);
  const recentValues = new Set(recent.map((item) => item.value));

  const grouped = new Map<string, PickerItem[]>();
  for (const item of rest) {
    if (recentValues.has(item.value)) continue;
    const label = item.section ?? PROJECTS_SECTION;
    grouped.set(label, [...(grouped.get(label) ?? []), item]);
  }

  return [
    { label: '', recent: false, items: pinned },
    { label: RECENT_SECTION, recent: true, items: recent },
    ...[...grouped].map(([label, list]) => ({ label, recent: false, items: list })),
  ].filter((section) => section.items.length > 0);
}

/**
 * The registered projects as picker items, valued by project id. A project whose folder is
 * unavailable is marked, and disabled when nothing can run in it.
 */
export function projectPickerItems(
  projects: readonly ProjectDetails[],
  options: { disableUnavailable?: boolean; valuePrefix?: string } = {},
): PickerItem[] {
  return projects.map(({ project, availability }) => {
    const unavailable = availability.status !== 'available';
    return {
      value: `${options.valuePrefix ?? ''}${project.id}`,
      label: project.name,
      projectId: project.id,
      ...(unavailable ? { detail: 'Unavailable' } : {}),
      ...(unavailable && options.disableUnavailable === true ? { disabled: true } : {}),
    };
  });
}

/** Heading of the Git repositories of a repository picker. */
export const REPOSITORIES_SECTION = 'Repositories';

/**
 * The Git repositories as picker items, valued by repository root. A repository of a
 * registered project can be listed under "Recently opened"; repositories sharing a name
 * show their folder, so they can be told apart.
 */
export function repositoryPickerItems(entries: readonly GitRepositoryEntry[]): PickerItem[] {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
  return entries.map((entry) => {
    const projectId = entry.projectIds[0];
    return {
      value: entry.repositoryRoot,
      label: entry.name,
      section: REPOSITORIES_SECTION,
      icon: 'repository',
      ...(projectId === undefined ? {} : { projectId }),
      ...((counts.get(entry.name) ?? 0) > 1 ? { detail: entry.repositoryRoot } : {}),
    };
  });
}
