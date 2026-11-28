import {
  HOSTING_PULL_REQUEST_NOTICES_MAX,
  HOSTING_PULL_REQUEST_NOTICE_GROUP_OVER,
  HOSTING_PULL_REQUEST_REFRESH_DEFAULT,
  HOSTING_PULL_REQUEST_REFRESH_MAX_MINUTES,
  HostingPullRequestSettingsSchema,
  NOTIFICATION_MESSAGE_MAX,
  NOTIFICATION_TITLE_MAX,
  parseInput,
  type CreateNotificationInput,
  type HostingPullRequest,
  type HostingPullRequestScan,
  type HostingPullRequestSchedule,
  type HostingPullRequestSettings,
} from '@atlas/contracts';
import { describeError, type Logger } from '@atlas/shared';
import type { HostingSettingsStore } from './ports.js';

export const PULL_REQUEST_SETTINGS_KEY = 'hosting.pullRequests.settings';
export const PULL_REQUEST_NOTICES_KEY = 'hosting.pullRequests.notices';

const DEFAULT_SETTINGS: HostingPullRequestSettings = {
  autoRefresh: false,
  intervalMinutes: HOSTING_PULL_REQUEST_REFRESH_DEFAULT,
};

/** Review requests already notified, oldest first; `baselined` once the first refresh ran. */
interface NoticeState {
  version: 1;
  baselined: boolean;
  keys: string[];
}

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface PullRequestWatcherDependencies {
  /** The same refresh as the button (all repositories). */
  refresh: () => Promise<HostingPullRequestScan>;
  settings: HostingSettingsStore;
  publish: (input: CreateNotificationInput) => Promise<void>;
  clock: { now(): Date };
  timers?: Timers;
  logger: Logger;
}

const MINUTE_MS = 60_000;
/** Review requests close together are one system notification (SDD-009 Milestone B). */
const REVIEW_DEDUPE_KEY = 'pull-requests:review-requested';

const noticeKey = (pullRequest: HostingPullRequest) =>
  `${pullRequest.repositoryKey}#${pullRequest.number}`;

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const label = (pullRequest: HostingPullRequest) =>
  `${pullRequest.owner}/${pullRequest.name}#${pullRequest.number}`;

/**
 * Automatic pull request refresh and review request notices (SDD-024 Task 04 Milestones C
 * and D, PLAN-064). Off by default. While on, the refresh runs every interval; after a rate
 * limit or an unreachable provider the delay doubles up to an hour. Every refresh, by hand
 * or automatic, notifies review requests that are new for the user, once each; the first
 * refresh after enabling only records what is already pending.
 */
export class PullRequestWatcher {
  private settingsValue: HostingPullRequestSettings = DEFAULT_SETTINGS;
  private timer: unknown = null;
  private nextAt: Date | null = null;
  private delayMinutes: number | null = null;
  private started = false;
  /** Notice processing runs one refresh at a time over the stored state. */
  private observing: Promise<void> = Promise.resolve();
  private readonly timers: Timers;

  constructor(private readonly deps: PullRequestWatcherDependencies) {
    this.timers = deps.timers ?? {
      setTimeout: (callback, ms) => {
        const handle = setTimeout(callback, ms);
        handle.unref?.();
        return handle;
      },
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
  }

  /** Reads the stored settings and schedules the refresh when it is on. */
  async start(): Promise<void> {
    this.settingsValue = await this.readSettings();
    this.started = true;
    if (this.settingsValue.autoRefresh) this.schedule(this.settingsValue.intervalMinutes);
  }

  stop(): void {
    this.started = false;
    this.cancel();
  }

  private snapshot(): HostingPullRequestSchedule {
    return {
      settings: this.settingsValue,
      nextRefreshAt: this.nextAt?.toISOString() ?? null,
      currentDelayMinutes: this.delayMinutes,
    };
  }

  async scheduleInfo(): Promise<HostingPullRequestSchedule> {
    if (!this.started) this.settingsValue = await this.readSettings();
    return this.snapshot();
  }

  async setSettings(input: unknown): Promise<HostingPullRequestSchedule> {
    const next = parseInput(HostingPullRequestSettingsSchema, input);
    const enabling = next.autoRefresh && !this.settingsValue.autoRefresh;
    if (enabling) {
      // Requests pending before the user turned notices on are recorded, not announced.
      // Reset first: if it fails, the setting is not stored and nothing changes.
      await this.enqueue(() => this.writeNotices({ version: 1, baselined: false, keys: [] }));
    }
    await this.deps.settings.set(PULL_REQUEST_SETTINGS_KEY, JSON.stringify(next));
    this.settingsValue = next;
    this.cancel();
    if (this.started && next.autoRefresh) {
      // Turning it on reads now, which also records the baseline.
      this.schedule(enabling ? 0 : next.intervalMinutes);
    }
    this.deps.logger.info('Pull request automatic refresh changed', {
      autoRefresh: next.autoRefresh,
      intervalMinutes: next.intervalMinutes,
    });
    return this.snapshot();
  }

  /** Called after every refresh; notices only while the automatic refresh is on. */
  observe(scan: HostingPullRequestScan): Promise<void> {
    return this.enqueue(async () => {
      if (!this.settingsValue.autoRefresh) return;
      const state = await this.readNotices();
      const loaded = new Set(
        scan.repositories
          .filter((repository) => repository.state === 'LOADED')
          .map((repository) => repository.repositoryKey),
      );
      const requested = scan.pullRequests.filter(
        (pullRequest) => pullRequest.relation === 'REVIEW_REQUESTED',
      );
      const current = new Set(requested.map(noticeKey));
      const known = new Set(state.keys);
      // A request withdrawn from a repository that was read can be announced again later;
      // repositories not read this time keep what they had.
      const kept = state.keys.filter(
        (key) => current.has(key) || !loaded.has(key.slice(0, key.lastIndexOf('#'))),
      );
      const fresh = requested.filter((pullRequest) => !known.has(noticeKey(pullRequest)));
      const keys = [...kept, ...fresh.map(noticeKey)].slice(-HOSTING_PULL_REQUEST_NOTICES_MAX);
      await this.writeNotices({ version: 1, baselined: true, keys });
      if (state.baselined && fresh.length > 0) await this.announce(fresh);
    });
  }

  private async announce(fresh: HostingPullRequest[]): Promise<void> {
    if (fresh.length > HOSTING_PULL_REQUEST_NOTICE_GROUP_OVER) {
      const shown = fresh.slice(0, HOSTING_PULL_REQUEST_NOTICE_GROUP_OVER).map(label);
      const rest = fresh.length - shown.length;
      await this.deps.publish({
        type: 'ACTION_REQUIRED',
        category: 'PULL_REQUEST',
        title: `${fresh.length} reviews requested`,
        message: cut(`${shown.join(', ')} and ${rest} more.`, NOTIFICATION_MESSAGE_MAX),
        projectId: null,
        sourceName: 'Pull requests',
        action: { type: 'pull-requests' },
        dedupeKey: REVIEW_DEDUPE_KEY,
      });
      return;
    }
    for (const pullRequest of fresh) {
      await this.deps.publish({
        type: 'ACTION_REQUIRED',
        category: 'PULL_REQUEST',
        title: cut(`Review requested: ${pullRequest.title}`, NOTIFICATION_TITLE_MAX),
        message: cut(
          `${label(pullRequest)} by ${pullRequest.author.displayName ?? pullRequest.author.login ?? 'unknown'}: ${pullRequest.sourceBranch} → ${pullRequest.targetBranch}`,
          NOTIFICATION_MESSAGE_MAX,
        ),
        projectId: pullRequest.projects[0]?.projectId ?? null,
        sourceName: `${pullRequest.owner}/${pullRequest.name}`,
        action: { type: 'pull-requests' },
        dedupeKey: REVIEW_DEDUPE_KEY,
      });
    }
  }

  private schedule(minutes: number): void {
    this.cancel();
    this.delayMinutes = minutes === 0 ? this.settingsValue.intervalMinutes : minutes;
    this.nextAt = new Date(this.deps.clock.now().getTime() + minutes * MINUTE_MS);
    this.timer = this.timers.setTimeout(() => void this.tick(), minutes * MINUTE_MS);
  }

  private cancel(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.nextAt = null;
    this.delayMinutes = null;
  }

  private async tick(): Promise<void> {
    this.timer = null;
    const interval = this.settingsValue.intervalMinutes;
    const previous = this.delayMinutes ?? interval;
    let troubled: boolean;
    try {
      const scan = await this.deps.refresh();
      troubled = scan.repositories.some(
        (repository) => repository.state === 'RATE_LIMITED' || repository.state === 'UNREACHABLE',
      );
    } catch (error) {
      troubled = true;
      this.deps.logger.warn('Automatic pull request refresh failed', {
        error: describeError(error),
      });
    }
    // Settings may have changed while it ran.
    if (!this.started || !this.settingsValue.autoRefresh || this.timer !== null) return;
    const next = troubled
      ? Math.min(Math.max(previous, interval) * 2, HOSTING_PULL_REQUEST_REFRESH_MAX_MINUTES)
      : interval;
    if (troubled) {
      this.deps.logger.info('Automatic pull request refresh backs off', { minutes: next });
    }
    this.schedule(Math.max(next, interval));
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.observing.then(task);
    this.observing = run.catch((error: unknown) =>
      this.deps.logger.warn('Pull request notices could not be updated', {
        error: describeError(error),
      }),
    );
    return run;
  }

  private async readSettings(): Promise<HostingPullRequestSettings> {
    const parsed = this.parse(await this.deps.settings.get(PULL_REQUEST_SETTINGS_KEY));
    const result = HostingPullRequestSettingsSchema.safeParse(parsed);
    return result.success ? result.data : DEFAULT_SETTINGS;
  }

  private async readNotices(): Promise<NoticeState> {
    const parsed = this.parse(
      await this.deps.settings.get(PULL_REQUEST_NOTICES_KEY),
    ) as Partial<NoticeState> | null;
    if (
      parsed === null ||
      parsed.version !== 1 ||
      typeof parsed.baselined !== 'boolean' ||
      !Array.isArray(parsed.keys) ||
      !parsed.keys.every((key) => typeof key === 'string')
    ) {
      // Unreadable state starts over without announcing what is already pending.
      return { version: 1, baselined: false, keys: [] };
    }
    return { version: 1, baselined: parsed.baselined, keys: parsed.keys };
  }

  private writeNotices(state: NoticeState): Promise<void> {
    return this.deps.settings.set(PULL_REQUEST_NOTICES_KEY, JSON.stringify(state));
  }

  private parse(text: string | null): unknown {
    if (text === null) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }
}
