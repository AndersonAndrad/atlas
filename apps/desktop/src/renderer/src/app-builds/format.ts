import type {
  AccountExpoApp,
  AppBuild,
  AppBuildStatus,
  AppBuildsAccountOverview,
  AppBuildsSkippedProject,
  ExpoApp,
} from '@atlas/contracts';
import type { PickerItem } from '@/components/project-picker/picker-items';

export const STATUS_LABELS: Record<AppBuildStatus, string> = {
  NEW: 'New',
  IN_QUEUE: 'In queue',
  IN_PROGRESS: 'Building',
  PENDING_CANCEL: 'Cancelling',
  FINISHED: 'Ready',
  ERRORED: 'Failed',
  CANCELED: 'Cancelled',
};

export function statusTone(status: AppBuildStatus): 'ok' | 'running' | 'problem' | 'muted' {
  if (status === 'FINISHED') return 'ok';
  if (status === 'ERRORED') return 'problem';
  if (status === 'CANCELED') return 'muted';
  return 'running';
}

/** e.g. "1.2.0 (3)". */
export function versionLabel(build: AppBuild): string | null {
  if (build.appVersion === null && build.appBuildVersion === null) return null;
  return [build.appVersion, build.appBuildVersion === null ? null : `(${build.appBuildVersion})`]
    .filter(Boolean)
    .join(' ');
}

/** A safe file name for the save dialog, e.g. "my-app-1.2.0-3.apk". */
export function artifactFileName(build: AppBuild, appName: string): string {
  const extension =
    build.artifactUrl?.match(/\.(apk|aab|ipa|tar\.gz)(?:$|\?)/)?.[1] ??
    (build.platform === 'IOS' ? 'ipa' : 'apk');
  const base = [appName, build.appVersion, build.appBuildVersion]
    .filter((part): part is string => part !== null && part !== '')
    .join('-')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100);
  return `${base || 'app-build'}.${extension}`;
}

/** Every item of the checklist is done: ready for the store. */
export const validated = (build: AppBuild) =>
  build.validation !== null &&
  build.validation.installed &&
  build.validation.tested &&
  build.validation.versionChecked;

/** Identifies an app across projects: two projects may both have an app in "apps/mobile". */
export const appKey = (app: Pick<ExpoApp, 'projectId' | 'appDir'>) =>
  `${app.projectId}:${app.appDir}`;

/**
 * The account apps as picker items, valued by app key and listed under their project's
 * name, in the order the Engine sent them.
 */
export function appPickerItems(apps: readonly AccountExpoApp[]): PickerItem[] {
  return apps.map((app) => ({
    value: appKey(app),
    label: app.name,
    section: app.projectName,
    ...(app.appDir === '' ? {} : { detail: app.appDir }),
  }));
}

/**
 * The app to show: the current one when it is still listed, otherwise the first app of the
 * preferred project (the one selected in ATLAS), otherwise the first app.
 */
export function pickApp(
  apps: readonly AccountExpoApp[],
  currentKey: string | null,
  preferredProjectId: string | null,
): string | null {
  if (currentKey !== null && apps.some((app) => appKey(app) === currentKey)) return currentKey;
  const preferred = apps.find((app) => app.projectId === preferredProjectId) ?? apps[0];
  return preferred === undefined ? null : appKey(preferred);
}

/** e.g. "web (unavailable), api (timed out)". */
export function skippedProjectsLabel(skipped: readonly AppBuildsSkippedProject[]): string {
  return skipped
    .map(
      (item) =>
        `${item.projectName} (${item.reason === 'timed-out' ? 'timed out' : 'unavailable'})`,
    )
    .join(', ');
}

/** e.g. "logged in as wiiascend"; never claims a login the CLI did not confirm. */
export function accountLabel(overview: Pick<AppBuildsAccountOverview, 'account' | 'accountState'>) {
  if (overview.accountState === 'LOGGED_IN' && overview.account !== null)
    return `logged in as ${overview.account}`;
  if (overview.accountState === 'NOT_LOGGED_IN') return 'not logged in';
  return 'account unknown';
}
