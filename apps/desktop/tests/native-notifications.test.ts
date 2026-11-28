import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AtlasNotification, NotificationPreferences } from '@atlas/contracts';
import { noopLogger } from '@atlas/shared';
import { describe, expect, it } from 'vitest';
import { NativeNotifier, type NotifierWindow } from '../src/main/native-notifications';

function notification(overrides: Partial<AtlasNotification> = {}): AtlasNotification {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'ERROR',
    category: 'GIT',
    title: 'Push failed',
    message: 'The remote refused the push.',
    projectId: null,
    sourceName: 'atlas',
    sessionId: null,
    taskId: null,
    action: null,
    read: false,
    createdAt: '2026-11-28T12:00:00.000Z',
    readAt: null,
    ...overrides,
  };
}

function harness(
  options: {
    focused?: boolean;
    minimized?: boolean;
    window?: boolean;
    supported?: boolean;
    preferences?: NotificationPreferences | Error;
    failCreate?: boolean;
  } = {},
) {
  const shown: { title: string; body: string; closed: boolean; click?: () => void }[] = [];
  const activated: AtlasNotification[] = [];
  const warnings: string[] = [];
  let now = 1_000_000;
  const window: NotifierWindow = {
    isFocused: () => options.focused ?? false,
    isMinimized: () => options.minimized ?? false,
    isVisible: () => true,
  };
  const notifier = new NativeNotifier({
    appName: 'A.T.L.A.S',
    isSupported: () => options.supported ?? true,
    create: (content) => {
      if (options.failCreate) throw new Error('no notification daemon');
      const entry: (typeof shown)[number] = { ...content, closed: false };
      shown.push(entry);
      return {
        show: () => undefined,
        close: () => {
          entry.closed = true;
        },
        on: (_event, listener) => {
          entry.click = listener;
        },
      };
    },
    window: () => (options.window === false ? null : window),
    preferences: async () => {
      const value = options.preferences ?? { systemNotifications: true, hideContent: false };
      if (value instanceof Error) throw value;
      return value;
    },
    activate: (item) => activated.push(item),
    now: () => now,
    logger: { ...noopLogger, warn: (message) => warnings.push(message) },
  });
  return {
    notifier,
    shown,
    activated,
    warnings,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('NativeNotifier (SDD-009 Milestone B)', () => {
  it('shows high priority notifications while ATLAS is not in front, and opens them on click', async () => {
    const { notifier, shown, activated } = harness();
    const item = notification();
    await notifier.handle(item, null);
    expect(shown).toEqual([
      expect.objectContaining({
        title: 'Push failed',
        body: 'atlas: The remote refused the push.',
      }),
    ]);
    shown[0]!.click!();
    expect(activated).toEqual([item]);
  });

  it.each(['SUCCESS', 'INFO', 'WARNING'] as const)(
    'keeps %s notifications in ATLAS only',
    async (type) => {
      const { notifier, shown } = harness();
      await notifier.handle(notification({ type }), null);
      expect(shown).toEqual([]);
    },
  );

  it('stays quiet while ATLAS is in front, and shows when it is minimized or closed', async () => {
    const focused = harness({ focused: true });
    await focused.notifier.handle(notification(), null);
    expect(focused.shown).toEqual([]);
    const minimized = harness({ focused: true, minimized: true });
    await minimized.notifier.handle(notification(), null);
    expect(minimized.shown).toHaveLength(1);
    const closed = harness({ window: false });
    await closed.notifier.handle(notification({ type: 'ACTION_REQUIRED' }), null);
    expect(closed.shown).toHaveLength(1);
  });

  it('respects the preferences, hidden content and unsupported systems', async () => {
    const off = harness({ preferences: { systemNotifications: false, hideContent: false } });
    await off.notifier.handle(notification(), null);
    expect(off.shown).toEqual([]);
    const hidden = harness({ preferences: { systemNotifications: true, hideContent: true } });
    await hidden.notifier.handle(notification(), null);
    expect(hidden.shown).toEqual([
      expect.objectContaining({
        title: 'A.T.L.A.S',
        body: 'A notification needs your attention.',
      }),
    ]);
    expect(JSON.stringify(hidden.shown)).not.toContain('Push failed');
    const unsupported = harness({ supported: false });
    await unsupported.notifier.handle(notification(), null);
    expect(unsupported.shown).toEqual([]);
  });

  it('groups notifications with the same key within a minute, then starts over', async () => {
    const { notifier, shown, advance } = harness();
    await notifier.handle(notification({ title: 'Review requested: A' }), 'reviews');
    advance(10_000);
    await notifier.handle(notification({ title: 'Review requested: B' }), 'reviews');
    await notifier.handle(notification({ title: 'Other' }), null);
    expect(shown.map((item) => [item.title, item.closed])).toEqual([
      ['Review requested: A', true],
      ['Review requested: B (+1 more)', false],
      ['Other', false],
    ]);
    advance(61_000);
    await notifier.handle(notification({ title: 'Review requested: C' }), 'reviews');
    expect(shown.at(-1)!.title).toBe('Review requested: C');
  });

  it('never fails the event flow when preferences or the system notification fail', async () => {
    const broken = harness({ preferences: new Error('engine restarting') });
    await expect(broken.notifier.handle(notification(), null)).resolves.toBeUndefined();
    expect(broken.warnings).toEqual(['System notification preferences could not be read']);
    const failing = harness({ failCreate: true });
    await expect(failing.notifier.handle(notification(), null)).resolves.toBeUndefined();
    expect(failing.warnings).toEqual(['System notification could not be shown']);
  });
});

describe('Windows notification identity', () => {
  it('declares the AppUserModelId of the installer', () => {
    const root = path.join(import.meta.dirname, '..');
    const appId = /^appId:\s*(\S+)/m.exec(
      readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'),
    )?.[1];
    const main = readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
    expect(appId).toBeDefined();
    expect(main).toContain(`const WINDOWS_APP_USER_MODEL_ID = '${appId}';`);
  });
});
