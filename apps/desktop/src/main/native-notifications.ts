import {
  NOTIFICATION_GROUP_WINDOW_MS,
  notificationPriority,
  type AtlasNotification,
  type NotificationPreferences,
} from '@atlas/contracts';
import { describeError, type Logger } from '@atlas/shared';

/** What ATLAS needs of an Electron `Notification`. */
export interface SystemNotification {
  show(): void;
  close(): void;
  on(event: 'click', listener: () => void): void;
}

export interface NotifierWindow {
  isFocused(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
}

export interface NativeNotifierDependencies {
  appName: string;
  isSupported(): boolean;
  create(options: { title: string; body: string }): SystemNotification;
  /** The main window, or null when it is closed. */
  window(): NotifierWindow | null;
  preferences(): Promise<NotificationPreferences>;
  /** Brings the window to the front and opens what the notification refers to. */
  activate(notification: AtlasNotification): void;
  now(): number;
  logger: Logger;
}

/** System notifications kept referenced, so their click handlers are not collected. */
const RETAINED_MAX = 20;
const TITLE_MAX = 120;
const BODY_MAX = 300;

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

interface Group {
  notification: SystemNotification;
  count: number;
  startedAt: number;
}

/**
 * System notifications of the notification center (SDD-009 Milestone B, PLAN-065). Only high
 * priority notifications (action required, errors) appear, only while ATLAS is not in front,
 * and only when the user keeps them on. Notifications with the same grouping key within a
 * minute replace each other with a count. Clicking one brings ATLAS to the front and opens
 * its target, as the bell does.
 */
export class NativeNotifier {
  private readonly groups = new Map<string, Group>();
  private readonly retained: SystemNotification[] = [];

  constructor(private readonly deps: NativeNotifierDependencies) {}

  async handle(notification: AtlasNotification, dedupeKey: string | null): Promise<void> {
    if (notificationPriority(notification.type) !== 'HIGH') return;
    const window = this.deps.window();
    if (window !== null && window.isVisible() && !window.isMinimized() && window.isFocused()) {
      return;
    }
    let preferences: NotificationPreferences;
    try {
      if (!this.deps.isSupported()) return;
      preferences = await this.deps.preferences();
    } catch (error) {
      this.deps.logger.warn('System notification preferences could not be read', {
        error: describeError(error),
      });
      return;
    }
    if (!preferences.systemNotifications) return;

    const now = this.deps.now();
    for (const [key, group] of this.groups) {
      if (now - group.startedAt > NOTIFICATION_GROUP_WINDOW_MS) this.groups.delete(key);
    }
    const key = dedupeKey ?? `id:${notification.id}`;
    const previous = this.groups.get(key);
    const count = (previous?.count ?? 0) + 1;
    try {
      previous?.notification.close();
      const system = this.deps.create(this.content(notification, count, preferences.hideContent));
      system.on('click', () => this.deps.activate(notification));
      system.show();
      this.groups.set(key, { notification: system, count, startedAt: previous?.startedAt ?? now });
      this.retained.push(system);
      if (this.retained.length > RETAINED_MAX) this.retained.shift();
    } catch (error) {
      // The notification center still has it; the system notification is a convenience.
      this.deps.logger.warn('System notification could not be shown', {
        category: notification.category,
        error: describeError(error),
      });
    }
  }

  private content(
    notification: AtlasNotification,
    count: number,
    hideContent: boolean,
  ): { title: string; body: string } {
    const more = count > 1 ? ` (+${count - 1} more)` : '';
    if (hideContent) {
      return {
        title: this.deps.appName,
        body: `${count > 1 ? `${count} notifications need` : 'A notification needs'} your attention.`,
      };
    }
    const source = notification.sourceName === null ? '' : `${notification.sourceName}: `;
    return {
      title: cut(`${notification.title}${more}`, TITLE_MAX),
      body: cut(`${source}${notification.message}`, BODY_MAX),
    };
  }
}
