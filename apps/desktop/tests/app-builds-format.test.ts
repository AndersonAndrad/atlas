import type { AppBuild } from '@atlas/contracts';
import { describe, expect, it } from 'vitest';
import { artifactFileName, validated, versionLabel } from '../src/renderer/src/app-builds/format';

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
