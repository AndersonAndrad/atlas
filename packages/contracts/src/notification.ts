import { z } from 'zod';

// ---------------------------------------------------------------------------
// Notifications (SDD-009 Milestone A, PLAN-030)
// ---------------------------------------------------------------------------

export const NOTIFICATION_TYPES = [
  'INFO',
  'SUCCESS',
  'WARNING',
  'ERROR',
  'ACTION_REQUIRED',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_CATEGORIES = [
  'SYSTEM',
  'PROJECT',
  'TERMINAL',
  'GIT',
  'PREFLIGHT',
  'AGENT',
  'SESSION',
  'BACKGROUND_TASK',
  /** Review requests of the Pull Request Center (SDD-024 Task 04 Milestone D). */
  'PULL_REQUEST',
  /** EAS app builds that finished or failed (PLAN-069). */
  'APP_BUILD',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_TITLE_MAX = 120;
export const NOTIFICATION_MESSAGE_MAX = 500;
/** Stored notifications beyond this are removed, read ones first (FR-905). */
export const NOTIFICATION_MAX_STORED = 1_000;
/** Read notifications older than this are removed. */
export const NOTIFICATION_READ_RETENTION_DAYS = 30;

export const NotificationIdSchema = z.uuid({ message: 'Invalid notification identifier.' });

/**
 * Where a notification leads (FR-908). Only internal destinations: never a command or a
 * URL. The renderer checks the target still exists before showing it.
 */
export const NotificationActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('git-operation'),
    repositoryRoot: z.string().min(1).max(4096),
    operationId: z.uuid(),
  }),
  z.object({
    type: z.literal('preflight-run'),
    workspaceId: z.uuid(),
    runId: z.uuid(),
  }),
  z.object({
    type: z.literal('background-job'),
    jobId: z.uuid(),
  }),
  /** A task execution (SDD-025 Task 02): opens its task and can open its terminal. */
  z.object({
    type: z.literal('task-execution'),
    executionId: z.uuid(),
    taskId: z.uuid(),
    projectId: z.uuid().nullable(),
    workspacePath: z.string().min(1).max(4096).nullable(),
    terminalId: z.uuid(),
  }),
  /** The Pull requests view (SDD-024 Task 04 Milestone D); never the provider's page. */
  z.object({ type: z.literal('pull-requests') }),
  /** An app build in the App Builds view (PLAN-069). */
  z.object({ type: z.literal('app-build'), buildId: z.uuid(), projectId: z.uuid() }),
  /** A member of an AI team in the Agents console (SDD-028); the grid when it is gone. */
  z.object({
    type: z.literal('agents-console'),
    teamExecutionId: z.uuid(),
    stageIndex: z.number().int().min(0).max(5),
  }),
]);
export type NotificationAction = z.infer<typeof NotificationActionSchema>;

export interface AtlasNotification {
  id: string;
  type: NotificationType;
  category: NotificationCategory;
  /** Plain text; never rendered as HTML. */
  title: string;
  message: string;
  projectId: string | null;
  /** Shown with the notification, e.g. the project or repository name. */
  sourceName: string | null;
  sessionId: string | null;
  /** The operation the notification is about, e.g. a Git operation or Preflight run id. */
  taskId: string | null;
  action: NotificationAction | null;
  read: boolean;
  createdAt: string;
  readAt: string | null;
}

/** What publishers provide; the service assigns id, timestamps and read state. */
export interface CreateNotificationInput {
  type: NotificationType;
  category: NotificationCategory;
  title: string;
  message: string;
  projectId?: string | null;
  sourceName?: string | null;
  sessionId?: string | null;
  taskId?: string | null;
  action?: NotificationAction | null;
  /**
   * Notifications with the same key close together are one system notification (SDD-009
   * Milestone B). Not stored; the center still lists each one.
   */
  dedupeKey?: string | null;
}

// ---------------------------------------------------------------------------
// System notifications (SDD-009 Milestone B, PLAN-065)
// ---------------------------------------------------------------------------

export const NOTIFICATION_PRIORITIES = ['HIGH', 'NORMAL', 'LOW'] as const;
export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];

/** Derived from the type, so stored notifications need no change. */
export function notificationPriority(type: NotificationType): NotificationPriority {
  if (type === 'ACTION_REQUIRED' || type === 'ERROR') return 'HIGH';
  if (type === 'WARNING') return 'NORMAL';
  return 'LOW';
}

/** Notifications with the same key within this window are one system notification. */
export const NOTIFICATION_GROUP_WINDOW_MS = 60_000;
export const NOTIFICATION_DEDUPE_KEY_MAX = 200;

export const NotificationPreferencesSchema = z.strictObject({
  /** High priority notifications also appear in the system while ATLAS is not in focus. */
  systemNotifications: z.boolean(),
  /** System notifications show only the category, not the title or message. */
  hideContent: z.boolean(),
});
export type NotificationPreferences = z.infer<typeof NotificationPreferencesSchema>;

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  systemNotifications: true,
  hideContent: false,
};

export const NotificationListQuerySchema = z.strictObject({
  unreadOnly: z.boolean().default(false),
  limit: z.number().int().min(1).max(NOTIFICATION_MAX_STORED).default(200),
});
export type NotificationListQuery = z.input<typeof NotificationListQuerySchema>;

export interface NotificationList {
  items: AtlasNotification[];
  unread: number;
}

/** Work that stops when the application quits; asked before closing the window. */
export interface BackgroundWork {
  gitOperations: number;
  preflightRuns: number;
  /** Running and queued background jobs not counted above (SDD-012). */
  backgroundJobs: number;
}
