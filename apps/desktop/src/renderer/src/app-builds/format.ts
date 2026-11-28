import type { AppBuild, AppBuildStatus } from '@atlas/contracts';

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
