import type { AccountExpoApp, AppBuild } from '@atlas/contracts';
import { describe, expect, it } from 'vitest';
import {
  accountLabel,
  appKey,
  artifactFileName,
  appPickerItems,
  pickApp,
  skippedProjectsLabel,
  validated,
  versionLabel,
} from '../src/renderer/src/app-builds/format';

const build = (overrides: Partial<AppBuild> = {}): AppBuild => ({
  id: '00000000-0000-4000-8000-000000000001',
  projectId: '00000000-0000-4000-8000-000000000002',
  appDir: 'apps/mobile',
  platform: 'ANDROID',
  profile: 'preview',
  status: 'FINISHED',
  appVersion: '1.2.0',
  appBuildVersion: '3',
  distribution: 'INTERNAL',
  gitCommitHash: null,
  gitCommitMessage: null,
  createdAt: '2026-11-28T10:00:00.000Z',
  completedAt: null,
  artifactUrl: 'https://expo.dev/artifacts/eas/abc.apk',
  pageUrl: null,
  errorMessage: null,
  validation: null,
  checkedAt: '2026-11-28T10:00:00.000Z',
  ...overrides,
});

describe('app build labels (PLAN-069)', () => {
  it('shows the version and versionCode', () => {
    expect(versionLabel(build())).toBe('1.2.0 (3)');
    expect(versionLabel(build({ appVersion: null, appBuildVersion: null }))).toBeNull();
  });

  it('suggests a safe file name with the artifact extension', () => {
    expect(artifactFileName(build(), 'Do For Me')).toBe('Do-For-Me-1.2.0-3.apk');
    expect(artifactFileName(build({ artifactUrl: 'https://expo.dev/a/x.aab' }), '../x')).toBe(
      'x-1.2.0-3.aab',
    );
    expect(artifactFileName(build({ platform: 'IOS', artifactUrl: null }), '***')).toBe(
      '1.2.0-3.ipa',
    );
  });

  it('is validated only when every item is checked', () => {
    const marks = { note: null, updatedBy: 'ana', updatedAt: 'x' };
    expect(validated(build())).toBe(false);
    expect(
      validated(
        build({ validation: { installed: true, tested: true, versionChecked: false, ...marks } }),
      ),
    ).toBe(false);
    expect(
      validated(
        build({ validation: { installed: true, tested: true, versionChecked: true, ...marks } }),
      ),
    ).toBe(true);
  });
});

const P1 = '00000000-0000-4000-8000-0000000000a1';
const P2 = '00000000-0000-4000-8000-0000000000a2';
const accountApp = (projectId: string, projectName: string, appDir: string): AccountExpoApp => ({
  projectId,
  projectName,
  appDir,
  name: appDir || projectName,
  profiles: ['preview'],
});
// Two projects may have an app in the same folder.
const apps = [
  accountApp(P1, 'alpha', ''),
  accountApp(P1, 'alpha', 'apps/mobile'),
  accountApp(P2, 'beta', 'apps/mobile'),
];

describe('account-first app picker (PLAN-073)', () => {
  it('keys apps by project and folder', () => {
    expect(appKey(apps[1]!)).not.toBe(appKey(apps[2]!));
  });

  it('lists apps in the picker under their project, in the order received', () => {
    expect(appPickerItems(apps)).toEqual([
      { value: appKey(apps[0]!), label: 'alpha', section: 'alpha' },
      { value: appKey(apps[1]!), label: 'apps/mobile', section: 'alpha', detail: 'apps/mobile' },
      { value: appKey(apps[2]!), label: 'apps/mobile', section: 'beta', detail: 'apps/mobile' },
    ]);
    expect(appPickerItems([])).toEqual([]);
  });

  it('keeps the picked app while it is listed', () => {
    expect(pickApp(apps, appKey(apps[2]!), P1)).toBe(appKey(apps[2]!));
  });

  it('falls back to the project open in ATLAS, then to the first app', () => {
    expect(pickApp(apps, null, P2)).toBe(appKey(apps[2]!));
    expect(pickApp(apps, `${P2}:gone`, P2)).toBe(appKey(apps[2]!));
    expect(pickApp(apps, null, 'not-registered')).toBe(appKey(apps[0]!));
    expect(pickApp(apps, null, null)).toBe(appKey(apps[0]!));
    expect(pickApp([], 'any', P1)).toBeNull();
  });

  it('labels the account from the confirmed state only', () => {
    expect(accountLabel({ accountState: 'LOGGED_IN', account: 'wiiascend' })).toBe(
      'logged in as wiiascend',
    );
    expect(accountLabel({ accountState: 'LOGGED_IN', account: null })).toBe('account unknown');
    expect(accountLabel({ accountState: 'NOT_LOGGED_IN', account: null })).toBe('not logged in');
    expect(accountLabel({ accountState: 'UNKNOWN', account: 'stale' })).toBe('account unknown');
  });

  it('names the projects that were not searched', () => {
    expect(
      skippedProjectsLabel([
        { projectId: P1, projectName: 'alpha', reason: 'unavailable' },
        { projectId: P2, projectName: 'beta', reason: 'timed-out' },
      ]),
    ).toBe('alpha (unavailable), beta (timed out)');
  });
});
