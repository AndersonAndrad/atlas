import type {
  CreateNotificationInput,
  HostingPullRequest,
  HostingPullRequestRepository,
  HostingPullRequestScan,
} from '@atlas/contracts';
import {
  PULL_REQUEST_NOTICES_KEY,
  PULL_REQUEST_SETTINGS_KEY,
  PullRequestWatcher,
} from '@atlas/hosting';
import { noopLogger } from '@atlas/shared';
import { describe, expect, it, vi } from 'vitest';

const REPO = 'github:github.com/acme/api';

function pullRequest(number: number, relation: HostingPullRequest['relation']): HostingPullRequest {
  return {
    repositoryKey: REPO,
    provider: 'GITHUB',
    owner: 'acme',
    name: 'api',
    projects: [{ projectId: '00000000-0000-4000-8000-0000000000a1', projectName: 'api' }],
    accountId: 'a1',
    number,
    title: `Change ${number}`,
    url: null,
    author: { login: 'bob', displayName: 'Bob' },
    sourceBranch: `feature/${number}`,
    targetBranch: 'main',
    draft: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    reviewers: [],
    teamReviewers: [],
    relation,
  };
}

function scanOf(
  pullRequests: HostingPullRequest[],
  state: HostingPullRequestRepository['state'] = 'LOADED',
): HostingPullRequestScan {
  return {
    pullRequests,
    repositories: [
      {
        repositoryKey: REPO,
        provider: 'GITHUB',
        owner: 'acme',
        name: 'api',
        projects: [],
        accountId: 'a1',
        state,
        message: null,
        pullRequestCount: pullRequests.length,
        truncated: false,
      },
    ],
    repositoriesNotChecked: 0,
    fetchedAt: '2026-11-28T12:00:00.000Z',
  };
}

function harness(options: { stored?: Record<string, string> } = {}) {
  const store = new Map(Object.entries(options.stored ?? {}));
  const published: CreateNotificationInput[] = [];
  const pending: { callback: () => void; ms: number; cleared: boolean }[] = [];
  let next: () => HostingPullRequestScan | Promise<HostingPullRequestScan> = () => scanOf([]);
  const refresh = vi.fn(async () => next());
  let now = new Date('2026-11-28T12:00:00.000Z');
  const watcher = new PullRequestWatcher({
    refresh,
    settings: {
      get: async (key) => store.get(key) ?? null,
      set: async (key, value) => void store.set(key, value),
    },
    publish: async (input) => void published.push(input),
    clock: { now: () => now },
    timers: {
      setTimeout: (callback, ms) => {
        const timer = { callback, ms, cleared: false };
        pending.push(timer);
        return timer;
      },
      clearTimeout: (handle) => {
        (handle as { cleared: boolean }).cleared = true;
      },
    },
    logger: noopLogger,
  });
  const active = () => pending.filter((timer) => !timer.cleared);
  /** Runs the one scheduled refresh and waits for it, its notices and the next schedule. */
  const fire = async () => {
    const [timer] = active();
    expect(timer).toBeDefined();
    timer!.cleared = true;
    now = new Date(now.getTime() + timer!.ms);
    timer!.callback();
    await vi.waitFor(() => expect(active()).toHaveLength(1));
  };
  return {
    watcher,
    store,
    published,
    refresh,
    active,
    fire,
    respond: (fn: typeof next) => {
      next = fn;
    },
  };
}

describe('PullRequestWatcher (SDD-024 Task 04 Milestones C and D)', () => {
  it('is off by default and schedules nothing', async () => {
    const { watcher, active, refresh } = harness();
    await watcher.start();
    expect(await watcher.scheduleInfo()).toEqual({
      settings: { autoRefresh: false, intervalMinutes: 15 },
      nextRefreshAt: null,
      currentDelayMinutes: null,
    });
    expect(active()).toHaveLength(0);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('reads at once when enabled, then every interval, and keeps the setting', async () => {
    const { watcher, active, fire, refresh, store } = harness();
    await watcher.start();
    const schedule = await watcher.setSettings({ autoRefresh: true, intervalMinutes: 5 });
    expect(schedule.nextRefreshAt).toBe('2026-11-28T12:00:00.000Z');
    expect(active()[0]!.ms).toBe(0);
    await fire();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(active()[0]!.ms).toBe(5 * 60_000);
    expect(JSON.parse(store.get(PULL_REQUEST_SETTINGS_KEY)!)).toEqual({
      autoRefresh: true,
      intervalMinutes: 5,
    });

    // A restart resumes the schedule from the stored setting.
    const restarted = harness({ stored: Object.fromEntries(store) });
    await restarted.watcher.start();
    expect(restarted.active()[0]!.ms).toBe(5 * 60_000);

    await watcher.setSettings({ autoRefresh: false, intervalMinutes: 5 });
    expect(active()).toHaveLength(0);
    await expect(
      watcher.setSettings({ autoRefresh: true, intervalMinutes: 7 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('doubles the delay after rate limits or failures, up to an hour, then recovers', async () => {
    const { watcher, active, fire, respond } = harness();
    await watcher.start();
    await watcher.setSettings({ autoRefresh: true, intervalMinutes: 15 });
    respond(() => scanOf([], 'RATE_LIMITED'));
    await fire();
    expect(active()[0]!.ms).toBe(30 * 60_000);
    respond(() => Promise.reject(new Error('offline')));
    await fire();
    expect(active()[0]!.ms).toBe(60 * 60_000);
    expect((await watcher.scheduleInfo()).currentDelayMinutes).toBe(60);
    respond(() => scanOf([], 'UNREACHABLE'));
    await fire();
    expect(active()[0]!.ms).toBe(60 * 60_000);
    respond(() => scanOf([]));
    await fire();
    expect(active()[0]!.ms).toBe(15 * 60_000);
  });

  it('records what is pending when enabled, then notifies new requests once', async () => {
    const { watcher, published, store } = harness();
    await watcher.start();
    await watcher.setSettings({ autoRefresh: true, intervalMinutes: 15 });
    await watcher.observe(scanOf([pullRequest(1, 'REVIEW_REQUESTED'), pullRequest(2, 'OTHER')]));
    expect(published).toEqual([]);

    await watcher.observe(
      scanOf([pullRequest(1, 'REVIEW_REQUESTED'), pullRequest(3, 'REVIEW_REQUESTED')]),
    );
    expect(published).toEqual([
      {
        type: 'ACTION_REQUIRED',
        category: 'PULL_REQUEST',
        title: 'Review requested: Change 3',
        message: 'acme/api#3 by Bob: feature/3 → main',
        projectId: '00000000-0000-4000-8000-0000000000a1',
        sourceName: 'acme/api',
        action: { type: 'pull-requests' },
        dedupeKey: 'pull-requests:review-requested',
      },
    ]);

    // Already notified: not again, also after a restart.
    const restarted = harness({ stored: Object.fromEntries(store) });
    await restarted.watcher.start();
    await restarted.watcher.observe(
      scanOf([pullRequest(1, 'REVIEW_REQUESTED'), pullRequest(3, 'REVIEW_REQUESTED')]),
    );
    expect(restarted.published).toEqual([]);
  });

  it('announces a request again after it was withdrawn, but not when its repository failed', async () => {
    const { watcher, published } = harness();
    await watcher.start();
    await watcher.setSettings({ autoRefresh: true, intervalMinutes: 15 });
    await watcher.observe(scanOf([]));
    await watcher.observe(scanOf([pullRequest(1, 'REVIEW_REQUESTED')]));
    expect(published).toHaveLength(1);
    // The repository could not be read: nothing is forgotten.
    await watcher.observe(scanOf([], 'RATE_LIMITED'));
    await watcher.observe(scanOf([pullRequest(1, 'REVIEW_REQUESTED')]));
    expect(published).toHaveLength(1);
    // Withdrawn, then asked again.
    await watcher.observe(scanOf([pullRequest(1, 'OTHER')]));
    await watcher.observe(scanOf([pullRequest(1, 'REVIEW_REQUESTED')]));
    expect(published).toHaveLength(2);
  });

  it('groups more than three new requests into one notification', async () => {
    const { watcher, published } = harness();
    await watcher.start();
    await watcher.setSettings({ autoRefresh: true, intervalMinutes: 15 });
    await watcher.observe(scanOf([]));
    await watcher.observe(
      scanOf([1, 2, 3, 4, 5].map((number) => pullRequest(number, 'REVIEW_REQUESTED'))),
    );
    expect(published).toEqual([
      expect.objectContaining({
        title: '5 reviews requested',
        message: 'acme/api#1, acme/api#2, acme/api#3 and 2 more.',
        projectId: null,
        action: { type: 'pull-requests' },
      }),
    ]);
  });

  it('does not notify while off, and starts over from a fresh baseline when turned on', async () => {
    const { watcher, published, store } = harness();
    await watcher.start();
    await watcher.observe(scanOf([pullRequest(1, 'REVIEW_REQUESTED')]));
    expect(store.has(PULL_REQUEST_NOTICES_KEY)).toBe(false);
    await watcher.setSettings({ autoRefresh: true, intervalMinutes: 15 });
    await watcher.observe(scanOf([pullRequest(1, 'REVIEW_REQUESTED')]));
    expect(published).toEqual([]);
  });

  it('keeps at most 2000 notified requests and survives unreadable state', async () => {
    const { watcher, store } = harness({
      stored: {
        [PULL_REQUEST_SETTINGS_KEY]: '{"autoRefresh":true,"intervalMinutes":15}',
        [PULL_REQUEST_NOTICES_KEY]: JSON.stringify({
          version: 1,
          baselined: true,
          keys: Array.from({ length: 2000 }, (_, index) => `github:github.com/other/r#${index}`),
        }),
      },
    });
    await watcher.start();
    await watcher.observe(scanOf([pullRequest(1, 'REVIEW_REQUESTED')]));
    const keys = (JSON.parse(store.get(PULL_REQUEST_NOTICES_KEY)!) as { keys: string[] }).keys;
    expect(keys).toHaveLength(2000);
    expect(keys.at(-1)).toBe(`${REPO}#1`);
    expect(keys[0]).toBe('github:github.com/other/r#1');

    const broken = harness({
      stored: {
        [PULL_REQUEST_SETTINGS_KEY]: 'not json',
        [PULL_REQUEST_NOTICES_KEY]: '{"version":1,"keys":"nope"}',
      },
    });
    await broken.watcher.start();
    expect((await broken.watcher.scheduleInfo()).settings.autoRefresh).toBe(false);
    await broken.watcher.setSettings({ autoRefresh: true, intervalMinutes: 15 });
    await broken.watcher.observe(scanOf([pullRequest(1, 'REVIEW_REQUESTED')]));
    expect(broken.published).toEqual([]);
  });
});
