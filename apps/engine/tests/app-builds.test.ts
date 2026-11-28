import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  AppBuild,
  BackgroundJob,
  CreateNotificationInput,
  JobExecutionReference,
} from '@atlas/contracts';
import type { AppBuildStore } from '@atlas/persistence';
import { noopLogger } from '@atlas/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../../../tests/support/temp.js';
import {
  EasCliRunner,
  easFailure,
  easVersion,
  jsonOutput,
  parseBuilds,
  toAppBuild,
  type EasCliResult,
} from '../src/adapters/eas-cli.js';
import { AppBuildService } from '../src/app-builds.js';

const BUILD = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PROJECT = '00000000-0000-4000-8000-0000000000a1';

const raw = (overrides: Record<string, unknown> = {}) => ({
  id: BUILD,
  status: 'IN_PROGRESS',
  platform: 'ANDROID',
  buildProfile: 'preview',
  appVersion: '1.2.0',
  appBuildVersion: '3',
  distribution: 'INTERNAL',
  gitCommitHash: 'abcdef1234567890',
  gitCommitMessage: 'feat: nfce‮',
  createdAt: '2026-11-28T10:00:00.000Z',
  completedAt: null,
  artifacts: null,
  error: null,
  project: { slug: 'do-for-me', ownerAccount: { name: 'wiiascend' } },
  extra: 'ignored',
  ...overrides,
});

describe('eas answers (PLAN-069)', () => {
  it('reads build lists, single builds and output after a warning line', () => {
    expect(parseBuilds(JSON.stringify([raw()]))).toHaveLength(1);
    expect(parseBuilds(JSON.stringify(raw()))).toHaveLength(1);
    expect(parseBuilds(`★ eas-cli 99 is available\n${JSON.stringify([raw()])}`)).toHaveLength(1);
    expect(parseBuilds(JSON.stringify([raw(), { id: 'nope' }]))).toHaveLength(1);
    expect(parseBuilds('no json here')).toBeNull();
    expect(jsonOutput('{"a":1}')).toEqual({ a: 1 });
  });

  it('maps a build with its page, cleaned text and only https artifacts', () => {
    const [build] = parseBuilds(
      JSON.stringify([
        raw({
          status: 'finished',
          artifacts: { buildUrl: 'https://expo.dev/artifacts/eas/x.apk' },
          completedAt: '2026-11-28T10:20:00Z',
        }),
      ]),
    )!;
    const mapped = toAppBuild(build!, { projectId: PROJECT, appDir: 'apps/mobile' }, 'now');
    expect(mapped).toMatchObject({
      status: 'FINISHED',
      platform: 'ANDROID',
      profile: 'preview',
      appVersion: '1.2.0',
      appBuildVersion: '3',
      gitCommitMessage: 'feat: nfce',
      artifactUrl: 'https://expo.dev/artifacts/eas/x.apk',
      pageUrl: `https://expo.dev/accounts/wiiascend/projects/do-for-me/builds/${BUILD}`,
      completedAt: '2026-11-28T10:20:00.000Z',
    });
    const [insecure] = parseBuilds(
      JSON.stringify([raw({ status: 'mystery', artifacts: { buildUrl: 'http://x/a.apk' } })]),
    )!;
    expect(toAppBuild(insecure!, { projectId: PROJECT, appDir: '' }, 'now')).toMatchObject({
      status: 'IN_PROGRESS',
      artifactUrl: null,
    });
  });

  it('reads the version and explains failures briefly', () => {
    expect(easVersion('eas-cli/16.3.1 darwin-arm64 node-v22.11.0')).toBe('16.3.1');
    expect(easVersion('?')).toBeNull();
    const result = (stderr: string): EasCliResult => ({
      exitCode: 1,
      stdout: '',
      stderr,
      timedOut: false,
    });
    expect(easFailure(result('Error: You are not logged in.'))).toContain('eas login');
    expect(easFailure(result('boom\n    at x (y.js:1)'))).toBe('eas failed: boom');
    expect(easFailure({ exitCode: null, stdout: '', stderr: '', timedOut: true })).toContain(
      'in time',
    );
  });
});

describe('locating eas (PLAN-069)', () => {
  let temp: ReturnType<typeof createTempDir>;
  beforeEach(() => {
    temp = createTempDir();
  });
  afterEach(() => temp.cleanup());

  const executable = (folder: string) => {
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'eas');
    writeFileSync(file, '#!/bin/sh\nexit 0\n');
    chmodSync(file, 0o755);
    return file;
  };

  it('prefers the project node_modules, from the app folder up, then PATH', async () => {
    const project = path.join(temp.dir, 'repo');
    const app = path.join(project, 'apps', 'mobile');
    mkdirSync(app, { recursive: true });
    const global = executable(path.join(temp.dir, 'bin'));
    const runner = new EasCliRunner({
      searchPath: async () => path.join(temp.dir, 'bin'),
      env: () => ({}),
      platform: process.platform,
      token: () => null,
    });
    expect(await runner.locate(app, project)).toEqual({ file: global, location: 'path' });
    const root = executable(path.join(project, 'node_modules', '.bin'));
    expect(await runner.locate(app, project)).toEqual({ file: root, location: 'project' });
    const own = executable(path.join(app, 'node_modules', '.bin'));
    expect(await runner.locate(app, project)).toEqual({ file: own, location: 'project' });
  });
});

class MemoryStore implements AppBuildStore {
  builds = new Map<string, AppBuild>();
  async listForApp(projectId: string, appDir: string) {
    return [...this.builds.values()]
      .filter((build) => build.projectId === projectId && build.appDir === appDir)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async listActive() {
    return [...this.builds.values()].filter((build) =>
      ['NEW', 'IN_QUEUE', 'IN_PROGRESS', 'PENDING_CANCEL'].includes(build.status),
    );
  }
  async get(id: string) {
    return this.builds.get(id) ?? null;
  }
  async save(build: AppBuild) {
    const merged = {
      ...build,
      validation: this.builds.get(build.id)?.validation ?? build.validation,
    };
    this.builds.set(build.id, merged);
    return merged;
  }
  async setValidation(id: string, validation: AppBuild['validation']) {
    this.builds.set(id, { ...this.builds.get(id)!, validation });
  }
}

describe('AppBuildService (PLAN-069)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let project: string;
  let store: MemoryStore;
  let calls: string[][];
  let answers: Map<string, EasCliResult>;
  let notifications: CreateNotificationInput[];
  let jobs: unknown[];
  let located: boolean;
  let service: AppBuildService;
  let timers: (() => void)[];
  const ok = (value: unknown): EasCliResult => ({
    exitCode: 0,
    stdout: JSON.stringify(value),
    stderr: '',
    timedOut: false,
  });

  beforeEach(() => {
    temp = createTempDir();
    project = path.join(temp.dir, 'do-for-me');
    const app = path.join(project, 'apps', 'mobile');
    mkdirSync(app, { recursive: true });
    writeFileSync(
      path.join(app, 'eas.json'),
      JSON.stringify({ build: { preview: {}, production: {}, 'bad profile!': {} } }),
    );
    writeFileSync(path.join(app, 'app.json'), JSON.stringify({ expo: { name: 'Do For Me' } }));
    mkdirSync(path.join(project, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(path.join(project, 'node_modules', 'pkg', 'eas.json'), '{}');
    store = new MemoryStore();
    calls = [];
    answers = new Map();
    notifications = [];
    jobs = [];
    located = true;
    timers = [];
    service = new AppBuildService({
      store,
      project: async (id) =>
        id === PROJECT ? { id, name: 'do-for-me', workspacePath: project, available: true } : null,
      cli: {
        locate: async () => (located ? { file: '/bin/eas', location: 'project' } : null),
        run: async (_file, args) => {
          calls.push([...args]);
          return (
            answers.get(args[0]!) ?? {
              exitCode: 1,
              stdout: '',
              stderr: 'unexpected',
              timedOut: false,
            }
          );
        },
      },
      hasToken: () => false,
      jobs: {
        create: async (input) => {
          jobs.push(input);
          return { id: 'job-1' } as BackgroundJob;
        },
      },
      publish: async (input) => void notifications.push(input),
      redact: (text) => text,
      user: () => 'ana',
      timers: {
        setTimeout: (callback) => {
          timers.push(callback);
          return callback;
        },
        clearTimeout: () => undefined,
      },
      clock: { now: () => new Date('2026-11-28T11:00:00.000Z') },
      logger: noopLogger,
    });
  });
  afterEach(() => temp.cleanup());

  it('finds Expo apps with their profiles, and explains a missing CLI', async () => {
    answers.set('--version', {
      exitCode: 0,
      stdout: 'eas-cli/16.3.1 darwin',
      stderr: '',
      timedOut: false,
    });
    answers.set('whoami', { exitCode: 0, stdout: 'wiiascend\n', stderr: '', timedOut: false });
    const overview = await service.overview({ projectId: PROJECT });
    expect(overview.apps).toEqual([
      {
        projectId: PROJECT,
        appDir: 'apps/mobile',
        name: 'Do For Me',
        profiles: ['preview', 'production'],
      },
    ]);
    expect(overview.cli).toEqual({
      available: true,
      location: 'project',
      version: '16.3.1',
      reason: null,
    });
    expect(overview.account).toBe('wiiascend');
    located = false;
    const missing = await service.overview({ projectId: PROJECT });
    expect(missing.cli.available).toBe(false);
    expect(missing.cli.reason).toContain('--save-exact eas-cli@<version>');
  });

  it('lists builds from EAS and keeps them', async () => {
    answers.set(
      'build:list',
      ok([raw(), raw({ id: OTHER, status: 'FINISHED', createdAt: '2026-11-27T10:00:00.000Z' })]),
    );
    const builds = await service.list({ projectId: PROJECT, appDir: 'apps/mobile', refresh: true });
    expect(builds.map((build) => build.id)).toEqual([BUILD, OTHER]);
    expect(calls[0]).toEqual([
      'build:list',
      '--json',
      '--non-interactive',
      '--platform',
      'all',
      '--limit',
      '20',
    ]);
    expect(await service.list({ projectId: PROJECT, appDir: 'apps/mobile' })).toHaveLength(2);
    await expect(service.list({ projectId: PROJECT, appDir: 'apps/other' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('starts builds only for known profiles, as a job that queues them on EAS', async () => {
    await expect(
      service.start({
        projectId: PROJECT,
        appDir: 'apps/mobile',
        platform: 'android',
        profile: 'nope',
        confirm: true,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.start({
        projectId: PROJECT,
        appDir: 'apps/mobile',
        platform: 'android',
        profile: 'preview',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await service.start({
      projectId: PROJECT,
      appDir: 'apps/mobile',
      platform: 'android',
      profile: 'preview',
      confirm: true,
    });
    expect(jobs).toEqual([
      {
        type: 'INTEGRATION',
        kind: 'eas-build',
        projectId: PROJECT,
        appDir: 'apps/mobile',
        platform: 'android',
        profile: 'preview',
      },
    ]);

    answers.set('build', ok([raw({ status: 'NEW' })]));
    const references: JobExecutionReference[] = [];
    const result = await service.runStart({
      job: {
        projectId: PROJECT,
        payload: {
          type: 'INTEGRATION',
          kind: 'eas-build',
          appDir: 'apps/mobile',
          platform: 'android',
          profile: 'preview',
        },
      } as BackgroundJob,
      attempt: 1,
      signal: new AbortController().signal,
      progress: () => undefined,
      reference: (reference) => references.push(reference),
    });
    expect(result).toEqual({ status: 'COMPLETED', errorSummary: 'Queued on EAS: 11111111.' });
    expect(calls.at(-1)).toEqual([
      'build',
      '--platform',
      'android',
      '--profile',
      'preview',
      '--non-interactive',
      '--no-wait',
      '--json',
    ]);
    expect(references).toEqual([{ type: 'app-builds', projectId: PROJECT, buildIds: [BUILD] }]);
    expect((await store.get(BUILD))!.status).toBe('NEW');
  });

  it('follows active builds every minute, notifies once when they end, then stops', async () => {
    service.startFollowing();
    answers.set('build:list', ok([raw()]));
    await service.list({ projectId: PROJECT, appDir: 'apps/mobile', refresh: true });
    expect(timers).toHaveLength(1);

    answers.set('build:view', ok(raw({ status: 'IN_PROGRESS' })));
    await service.tick();
    expect(notifications).toEqual([]);
    expect(timers).toHaveLength(2);

    answers.set(
      'build:view',
      ok(
        raw({
          status: 'FINISHED',
          artifacts: { buildUrl: 'https://expo.dev/artifacts/eas/x.apk' },
        }),
      ),
    );
    await service.tick();
    expect(notifications).toEqual([
      expect.objectContaining({
        type: 'ACTION_REQUIRED',
        category: 'APP_BUILD',
        title: 'App build ready to validate',
        message:
          'Do For Me · android · preview · 1.2.0 (3). Install it and check it before releasing.',
        action: { type: 'app-build', buildId: BUILD, projectId: PROJECT },
      }),
    ]);
    // Nothing is active any more: no new check is scheduled.
    expect(timers).toHaveLength(2);
    await service.tick();
    expect(notifications).toHaveLength(1);
  });

  it('records the validation checklist and downloads with a checksum', async () => {
    store.builds.set(
      BUILD,
      toAppBuild(
        parseBuilds(JSON.stringify(raw()))![0]!,
        { projectId: PROJECT, appDir: 'apps/mobile' },
        'x',
      ),
    );
    const target = path.join(temp.dir, 'out', 'app.apk');
    mkdirSync(path.dirname(target));
    await expect(service.download({ buildId: BUILD, path: target })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    store.builds.set(BUILD, {
      ...store.builds.get(BUILD)!,
      status: 'FINISHED',
      artifactUrl: 'https://expo.dev/a.apk',
    });
    const content = Buffer.from('fake apk bytes');
    const downloading = new AppBuildService({
      ...(service as unknown as { deps: ConstructorParameters<typeof AppBuildService>[0] }).deps,
      fetch: async () =>
        ({
          ok: true,
          status: 200,
          url: 'https://storage.example/a.apk',
          body: new Response(content).body,
        }) as unknown as Response,
    });
    const saved = await downloading.download({ buildId: BUILD, path: target });
    expect(saved).toEqual({
      path: target,
      bytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    });
    expect(readFileSync(target)).toEqual(content);
    expect(existsSync(`${target}.part`)).toBe(false);

    const validated = await service.setValidation({
      buildId: BUILD,
      installed: true,
      tested: true,
      versionChecked: false,
      note: '  ',
    });
    expect(validated.validation).toMatchObject({
      installed: true,
      tested: true,
      versionChecked: false,
      updatedBy: 'ana',
    });
  });
});
