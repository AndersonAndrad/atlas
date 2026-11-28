import { z } from 'zod';
import { ProjectIdSchema } from './project.js';

// ---------------------------------------------------------------------------
// App Builds (PLAN-069): Expo EAS builds of a project's apps, followed through the local
// `eas` CLI (never `npx eas-cli@latest`), so an APK can be installed and validated before it
// reaches a store. Builds start only after the user confirms.
// ---------------------------------------------------------------------------

export const APP_BUILD_PLATFORMS = ['ANDROID', 'IOS'] as const;
export type AppBuildPlatform = (typeof APP_BUILD_PLATFORMS)[number];

/** EAS build statuses; `NEW`, `IN_QUEUE` and `IN_PROGRESS` are still running. */
export const APP_BUILD_STATUSES = [
  'NEW',
  'IN_QUEUE',
  'IN_PROGRESS',
  'PENDING_CANCEL',
  'FINISHED',
  'ERRORED',
  'CANCELED',
] as const;
export type AppBuildStatus = (typeof APP_BUILD_STATUSES)[number];
export const ACTIVE_APP_BUILD_STATUSES: readonly AppBuildStatus[] = [
  'NEW',
  'IN_QUEUE',
  'IN_PROGRESS',
  'PENDING_CANCEL',
];

/** Active builds are checked this often (PLAN-069 Q4); nothing runs without one. */
export const APP_BUILD_POLL_SECONDS = 60;
export const APP_BUILD_NOTE_MAX = 1000;

/** An Expo app of a project: a folder with `eas.json`. */
export interface ExpoApp {
  projectId: string;
  /** Relative to the project folder; "" for the project folder itself. */
  appDir: string;
  /** From `app.json` (`expo.name`), or the folder name. */
  name: string;
  /** Build profiles of `eas.json`. */
  profiles: string[];
}

export interface AppBuildsOverview {
  apps: ExpoApp[];
  cli: {
    available: boolean;
    /** Where `eas` was found, e.g. the project's node_modules; null when missing. */
    location: 'project' | 'path' | null;
    version: string | null;
    /** Safe to show; null when available. */
    reason: string | null;
  };
  /** The Expo account `eas whoami` reports; null when not logged in or unknown. */
  account: string | null;
  /** An EXPO_TOKEN is stored (encrypted) for the CLI. */
  hasToken: boolean;
}

export interface AppBuildValidation {
  installed: boolean;
  tested: boolean;
  versionChecked: boolean;
  note: string | null;
  /** Who marked it (the operating system user) and when. */
  updatedBy: string;
  updatedAt: string;
}

export interface AppBuild {
  /** The EAS build id. */
  id: string;
  projectId: string;
  appDir: string;
  platform: AppBuildPlatform;
  profile: string | null;
  status: AppBuildStatus;
  /** e.g. "1.2.0". */
  appVersion: string | null;
  /** versionCode (Android) or build number (iOS). */
  appBuildVersion: string | null;
  distribution: string | null;
  gitCommitHash: string | null;
  gitCommitMessage: string | null;
  createdAt: string;
  completedAt: string | null;
  /** The APK, AAB or IPA; only when finished. */
  artifactUrl: string | null;
  /** The build page on expo.dev, with Install and its QR code. */
  pageUrl: string | null;
  errorMessage: string | null;
  validation: AppBuildValidation | null;
  /** The last time ATLAS read it from EAS. */
  checkedAt: string;
}

const AppDir = z
  .string()
  .max(500)
  .refine(
    (value) => !value.startsWith('/') && !value.split('/').includes('..') && !value.includes('\0'),
    'Choose an app of the project.',
  );

export const AppBuildsOverviewSchema = z.strictObject({ projectId: ProjectIdSchema });

export const ListAppBuildsSchema = z.strictObject({
  projectId: ProjectIdSchema,
  appDir: AppDir,
  /** Reads the latest builds from EAS; false returns what ATLAS has. */
  refresh: z.boolean().default(false),
});
export type ListAppBuildsInput = z.input<typeof ListAppBuildsSchema>;

export const StartAppBuildSchema = z.strictObject({
  projectId: ProjectIdSchema,
  appDir: AppDir,
  platform: z.enum(['android', 'ios']),
  profile: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9._-]+$/, 'Choose a build profile of eas.json.'),
  /** The user confirmed: a build uses the EAS queue and build credits (PLAN-069 R2). */
  confirm: z.literal(true),
});
export type StartAppBuildInput = z.infer<typeof StartAppBuildSchema>;

export const AppBuildIdSchema = z.uuid({ message: 'Invalid build.' });

export const SetAppBuildValidationSchema = z.strictObject({
  buildId: AppBuildIdSchema,
  installed: z.boolean(),
  tested: z.boolean(),
  versionChecked: z.boolean(),
  note: z.string().trim().max(APP_BUILD_NOTE_MAX).nullable(),
});
export type SetAppBuildValidationInput = z.infer<typeof SetAppBuildValidationSchema>;

/** What a download wrote, to compare with what is installed or uploaded. */
export interface AppBuildDownload {
  path: string;
  bytes: number;
  sha256: string;
}

export const ExpoTokenSchema = z
  .string()
  .trim()
  .min(10, 'Paste the access token.')
  .max(512)
  .refine((value) => /^[\x21-\x7e]+$/.test(value), 'A token has no spaces or special characters.');

/**
 * The EXPO_TOKEN lives in the same encrypted vault as hosting tokens, under this reserved
 * id; it is handed to the Engine in memory and only reaches the `eas` process environment.
 */
export const EXPO_TOKEN_CREDENTIAL_ID = '00000000-0000-4000-8000-0000000e4b0e';
