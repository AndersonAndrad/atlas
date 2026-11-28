import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import {
  ACCOUNT_APPS_MAX,
  ACCOUNT_SCAN_CONCURRENCY,
  ACCOUNT_SCAN_PROJECT_TIMEOUT_MS,
  ACTIVE_APP_BUILD_STATUSES,
  APP_BUILD_POLL_SECONDS,
  AppBuildIdSchema,
  AppBuildsOverviewSchema,
  ListAppBuildsSchema,
  SetAppBuildValidationSchema,
  StartAppBuildSchema,
  parseInput,
  type AccountExpoApp,
  type AppBuild,
  type AppBuildDownload,
  type AppBuildsAccountOverview,
  type AppBuildsAccountState,
  type AppBuildsCliStatus,
  type AppBuildsOverview,
  type AppBuildsSkippedProject,
  type BackgroundJob,
  type CreateJobInput,
  type CreateNotificationInput,
  type ExpoApp,
  type JobPayload,
} from '@atlas/contracts';
import type {
  CreateJobRequest,
  JobExecutionContext,
  JobExecutionResult,
  JobExecutor,
  PreparedJob,
} from '@atlas/jobs';
import type { AppBuildStore } from '@atlas/persistence';
import { AtlasError, describeError, type Logger } from '@atlas/shared';
import {
  APP_BUILD_LIST_LIMIT,
  easFailure,
  easNotLoggedIn,
  easVersion,
  parseBuilds,
  toAppBuild,
  type EasCliResult,
} from './adapters/eas-cli.js';

const SCAN_DEPTH = 3;
const SKIPPED_FOLDERS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.expo',
  'ios',
  'android',
  'coverage',
  '.next',
]);
const READ_TIMEOUT_MS = 60_000;
/** Uploading the project to EAS can take a while. */
const START_TIMEOUT_MS = 30 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Builds older than this are no longer checked, whatever EAS said last. */
const FOLLOW_MAX_MS = 48 * 60 * 60_000;
const FOLLOWED_PER_TICK = 20;
const ACCOUNT_CACHE_MS = 60_000;
const CLI_INFO_TIMEOUT_MS = 15_000;
const MISSING_CLI_REASON =
  'The eas CLI was not found. Add it to the project with an exact version (for example "pnpm add --save-dev --save-exact eas-cli@<version>") or install it globally.';

interface RegisteredProject {
  id: string;
  name: string;
  workspacePath: string;
  available: boolean;
}

interface AccountStatus {
  account: string | null;
  accountState: AppBuildsAccountState;
}

/** A project scan passed its deadline (PLAN-070 Q2). */
class ScanTimeout extends Error {}

export interface AppBuildCli {
  locate(
    appFolder: string,
    projectFolder: string,
  ): Promise<{ file: string; location: 'project' | 'path' } | null>;
  /** The `eas` of the PATH only; null when missing. */
  locateOnPath(): Promise<string | null>;
  run(
    file: string,
    args: readonly string[],
    options: { cwd: string; timeoutMs: number; signal?: AbortSignal },
  ): Promise<EasCliResult>;
}

export interface AppBuildServiceDependencies {
  store: AppBuildStore;
  project(projectId: string): Promise<RegisteredProject | null>;
  /** Every registered project, for the account-wide overview. */
  projects(): Promise<RegisteredProject[]>;
  /**
   * A folder owned by ATLAS where `eas --version` and `eas whoami` run without a project,
   * so no project's configuration is read for the account-wide overview.
   */
  workFolder: string;
  cli: AppBuildCli;
  hasToken(): boolean;
  jobs: { create(input: CreateJobInput): Promise<BackgroundJob> };
  publish(input: CreateNotificationInput): Promise<void>;
  /** Removes credentials from text that may reach the window or the log. */
  redact(text: string): string;
  /** The operating system user who marks a validation. */
  user(): string;
  fetch?: typeof fetch;
  timers?: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  onChanged?: (projectId: string) => void;
  clock: { now(): Date };
  logger: Logger;
}

const invalid = (field: string, message: string) =>
  new AtlasError('VALIDATION_FAILED', message, { issues: [{ field, message }] });

/**
 * App Builds (PLAN-069): the Expo apps of a project (folders with `eas.json`), their EAS
 * builds read through the local `eas` CLI, builds started as jobs after confirmation,
 * active builds checked every minute until they end (then a notification), downloads with
 * a SHA-256, and the user's validation checklist before a store release.
 */
export class AppBuildService {
  private timer: unknown = null;
  private started = false;
  private ticking = false;
  private readonly accounts = new Map<string, { at: number; status: AccountStatus }>();
  private readonly versions = new Map<string, string | null>();
  private readonly timers: NonNullable<AppBuildServiceDependencies['timers']>;

  constructor(private readonly deps: AppBuildServiceDependencies) {
    this.timers = deps.timers ?? {
      setTimeout: (callback, ms) => {
        const handle = setTimeout(callback, ms);
        handle.unref?.();
        return handle;
      },
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
  }

  // Overview -------------------------------------------------------------------

  async overview(input: unknown): Promise<AppBuildsOverview> {
    const { projectId } = parseInput(AppBuildsOverviewSchema, input);
    const project = await this.requireProject(projectId);
    const apps = await this.apps(project);
    const folder =
      apps[0] === undefined ? project.workspacePath : this.appFolder(project, apps[0].appDir);
    const located = await this.deps.cli.locate(folder, project.workspacePath);
    return { apps, ...(await this.cliAndAccount(located, folder)) };
  }

  /**
   * The `eas` CLI, the logged-in account and the Expo apps of every registered project
   * (PLAN-070). Unavailable or slow projects are listed as skipped, never failing the call.
   */
  async accountOverview(): Promise<AppBuildsAccountOverview> {
    const startedAt = Date.now();
    const projects = await this.deps.projects();
    const skipped: AppBuildsSkippedProject[] = [];
    const found: AccountExpoApp[] = [];
    const skip = (project: RegisteredProject, reason: AppBuildsSkippedProject['reason']) => {
      skipped.push({ projectId: project.id, projectName: project.name, reason });
    };
    const available: RegisteredProject[] = [];
    for (const project of projects) {
      if (project.available) available.push(project);
      else skip(project, 'unavailable');
    }
    await forEachLimited(available, ACCOUNT_SCAN_CONCURRENCY, async (project) => {
      const deadline = this.deps.clock.now().getTime() + ACCOUNT_SCAN_PROJECT_TIMEOUT_MS;
      try {
        const apps = await this.apps(project, deadline);
        found.push(...apps.map((app) => ({ ...app, projectName: project.name })));
      } catch (error) {
        if (error instanceof ScanTimeout) {
          skip(project, 'timed-out');
          return;
        }
        this.deps.logger.warn('App builds project scan failed', {
          projectId: project.id,
          error: describeError(error),
        });
        skip(project, 'unavailable');
      }
    });
    found.sort(
      (a, b) =>
        a.projectName.localeCompare(b.projectName) ||
        a.projectId.localeCompare(b.projectId) ||
        a.appDir.localeCompare(b.appDir),
    );
    skipped.sort((a, b) => a.projectName.localeCompare(b.projectName));
    const apps = found.slice(0, ACCOUNT_APPS_MAX);
    const located = await this.locateForAccount(apps, available);
    if (located !== null) await mkdir(this.deps.workFolder, { recursive: true });
    const status = await this.cliAndAccount(located, this.deps.workFolder);
    this.deps.logger.info('App builds account overview read', {
      projects: projects.length,
      apps: found.length,
      skipped: skipped.length,
      truncated: found.length > ACCOUNT_APPS_MAX,
      cliAvailable: status.cli.available,
      accountState: status.accountState,
      durationMs: Date.now() - startedAt,
    });
    return {
      ...status,
      apps,
      skippedProjects: skipped,
      truncated: found.length > ACCOUNT_APPS_MAX,
      checkedAt: this.now(),
    };
  }

  /** The PATH first; otherwise the project-local `eas` of the first listed app. */
  private async locateForAccount(
    apps: readonly ExpoApp[],
    projects: readonly RegisteredProject[],
  ): Promise<{ file: string; location: 'project' | 'path' } | null> {
    const onPath = await this.deps.cli.locateOnPath();
    if (onPath !== null) return { file: onPath, location: 'path' };
    const first = apps[0];
    const project = first && projects.find((item) => item.id === first.projectId);
    if (first === undefined || project === undefined) return null;
    return this.deps.cli.locate(this.appFolder(project, first.appDir), project.workspacePath);
  }

  /** What the overviews report about the CLI and the account, run in `cwd`. */
  private async cliAndAccount(
    located: { file: string; location: 'project' | 'path' } | null,
    cwd: string,
  ): Promise<{ cli: AppBuildsCliStatus; hasToken: boolean } & AccountStatus> {
    const hasToken = this.deps.hasToken();
    if (located === null) {
      return {
        cli: { available: false, location: null, version: null, reason: MISSING_CLI_REASON },
        account: null,
        accountState: 'UNKNOWN',
        hasToken,
      };
    }
    const [version, status] = await Promise.all([
      this.version(located.file, cwd),
      this.account(located.file, cwd),
    ]);
    return {
      cli: { available: true, location: located.location, version, reason: null },
      ...status,
      hasToken,
    };
  }

  // Builds ---------------------------------------------------------------------

  async list(input: unknown): Promise<AppBuild[]> {
    const value = parseInput(ListAppBuildsSchema, input);
    const { project, app } = await this.requireApp(value.projectId, value.appDir);
    if (value.refresh) {
      const result = await this.eas(project, app.appDir, [
        'build:list',
        '--json',
        '--non-interactive',
        '--platform',
        'all',
        '--limit',
        String(APP_BUILD_LIST_LIMIT),
      ]);
      const builds = parseBuilds(result.stdout);
      if (builds === null) throw invalid('refresh', 'eas did not answer with a build list.');
      const now = this.now();
      for (const raw of builds) {
        await this.save(toAppBuild(raw, { projectId: project.id, appDir: app.appDir }, now), false);
      }
      this.follow();
    }
    return this.deps.store.listForApp(project.id, app.appDir, APP_BUILD_LIST_LIMIT);
  }

  /** Queues the confirmed build as a job; the job runs `eas build --no-wait`. */
  async start(input: unknown): Promise<BackgroundJob> {
    const value = parseInput(StartAppBuildSchema, input);
    const { app } = await this.requireApp(value.projectId, value.appDir);
    if (!app.profiles.includes(value.profile)) {
      throw invalid('profile', 'Choose a build profile of eas.json.');
    }
    return this.deps.jobs.create({
      type: 'INTEGRATION',
      kind: 'eas-build',
      projectId: value.projectId,
      appDir: value.appDir,
      platform: value.platform,
      profile: value.profile,
    });
  }

  async refresh(input: unknown): Promise<AppBuild> {
    const id = parseInput(AppBuildIdSchema, input);
    const build = await this.requireBuild(id);
    return this.check(build);
  }

  async setValidation(input: unknown): Promise<AppBuild> {
    const value = parseInput(SetAppBuildValidationSchema, input);
    const build = await this.requireBuild(value.buildId);
    const validation = {
      installed: value.installed,
      tested: value.tested,
      versionChecked: value.versionChecked,
      note: value.note === null || value.note === '' ? null : value.note,
      updatedBy: this.deps.user(),
      updatedAt: this.now(),
    };
    await this.deps.store.setValidation(build.id, validation);
    this.deps.logger.info('App build validation recorded', {
      buildId: build.id,
      installed: validation.installed,
      tested: validation.tested,
      versionChecked: validation.versionChecked,
    });
    this.changed(build.projectId);
    return { ...build, validation };
  }

  /** Downloads the artifact to a path the user chose in the main process. */
  async download(input: { buildId: string; path: string }): Promise<AppBuildDownload> {
    const build = await this.requireBuild(parseInput(AppBuildIdSchema, input.buildId));
    if (build.status !== 'FINISHED' || build.artifactUrl === null) {
      throw invalid('buildId', 'Only a finished build has a file to download.');
    }
    const target = path.resolve(input.path);
    const partial = `${target}.${randomUUID().slice(0, 8)}.part`;
    const hash = createHash('sha256');
    let bytes = 0;
    const fetchImpl = this.deps.fetch ?? fetch;
    try {
      const response = await fetchImpl(build.artifactUrl, {
        redirect: 'follow',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!response.ok || response.body === null) {
        throw invalid(
          'buildId',
          `The file could not be downloaded (HTTP ${response.status}). Refresh the build: its link may have expired.`,
        );
      }
      if (!response.url.startsWith('https:')) {
        throw invalid('buildId', 'The file was redirected to an insecure address.');
      }
      const source = Readable.fromWeb(response.body as WebReadableStream);
      source.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > DOWNLOAD_MAX_BYTES) source.destroy(new Error('too large'));
        hash.update(chunk);
      });
      await pipeline(source, createWriteStream(partial, { mode: 0o644 }));
      await rename(partial, target);
    } catch (error) {
      await rm(partial, { force: true }).catch(() => undefined);
      if (error instanceof AtlasError) throw error;
      this.deps.logger.warn('App build download failed', {
        buildId: build.id,
        error: describeError(error),
      });
      throw invalid(
        'buildId',
        'The file could not be downloaded. Check the connection and try again.',
      );
    }
    const result = { path: target, bytes, sha256: hash.digest('hex') };
    this.deps.logger.info('App build downloaded', { buildId: build.id, bytes });
    return result;
  }

  // Job (INTEGRATION, kind eas-build) -----------------------------------------------

  async jobPreparation(request: CreateJobRequest): Promise<PreparedJob> {
    if (request.type !== 'INTEGRATION') throw new AtlasError('VALIDATION_FAILED');
    const { project, app } = await this.requireApp(request.projectId, request.appDir);
    if (!app.profiles.includes(request.profile)) {
      throw invalid('profile', 'Choose a build profile of eas.json.');
    }
    return {
      title: `EAS build: ${app.name} · ${request.platform} · ${request.profile}`.slice(0, 120),
      description: null,
      projectId: project.id,
      workspacePath: this.appFolder(project, app.appDir),
      payload: {
        type: 'INTEGRATION',
        kind: 'eas-build',
        appDir: app.appDir,
        platform: request.platform,
        profile: request.profile,
      },
    };
  }

  async runStart(context: JobExecutionContext): Promise<JobExecutionResult> {
    const { job } = context;
    const payload = job.payload as Extract<JobPayload, { type: 'INTEGRATION' }>;
    if (job.projectId === null) return { status: 'FAILED', errorSummary: 'The project is gone.' };
    try {
      const { project, app } = await this.requireApp(job.projectId, payload.appDir);
      context.progress({ stage: 'Uploading the project to EAS', message: null });
      const result = await this.eas(
        project,
        app.appDir,
        [
          'build',
          '--platform',
          payload.platform,
          '--profile',
          payload.profile,
          '--non-interactive',
          '--no-wait',
          '--json',
        ],
        START_TIMEOUT_MS,
        context.signal,
      );
      const builds = parseBuilds(result.stdout) ?? [];
      if (builds.length === 0) {
        return { status: 'FAILED', errorSummary: 'eas did not report the build it started.' };
      }
      const now = this.now();
      for (const raw of builds) {
        await this.save(toAppBuild(raw, { projectId: project.id, appDir: app.appDir }, now), false);
      }
      context.reference({
        type: 'app-builds',
        projectId: project.id,
        buildIds: builds.map((raw) => raw.id),
      });
      this.follow();
      return {
        status: 'COMPLETED',
        errorSummary: `Queued on EAS: ${builds.map((raw) => raw.id.slice(0, 8)).join(', ')}.`,
      };
    } catch (error) {
      if (context.signal.aborted) return { status: 'CANCELLED', errorSummary: 'Cancelled.' };
      const summary = error instanceof AtlasError ? error.message : 'The build could not start.';
      return { status: 'FAILED', errorSummary: summary };
    }
  }

  // Following active builds (PLAN-069 Q4) ------------------------------------------

  /** Starts following builds that were still running when ATLAS stopped. */
  startFollowing(): void {
    this.started = true;
    this.follow();
  }

  stopFollowing(): void {
    this.started = false;
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  /** Schedules a check unless one is pending; ticks re-arm only while builds are active. */
  private follow(): void {
    if (!this.started || this.timer !== null) return;
    this.timer = this.timers.setTimeout(() => void this.tick(), APP_BUILD_POLL_SECONDS * 1000);
  }

  /** One check of the active builds; exposed for tests. */
  async tick(): Promise<void> {
    this.timer = null;
    if (this.ticking) return;
    this.ticking = true;
    let active = 0;
    try {
      const cutoff = this.deps.clock.now().getTime() - FOLLOW_MAX_MS;
      const followed = (await this.deps.store.listActive())
        .filter((build) => Date.parse(build.createdAt) >= cutoff)
        .slice(0, FOLLOWED_PER_TICK);
      for (const build of followed) {
        const checked = await this.check(build).catch((error: unknown) => {
          this.deps.logger.info('App build could not be checked', {
            buildId: build.id,
            error: describeError(error),
          });
          return build;
        });
        if (ACTIVE_APP_BUILD_STATUSES.includes(checked.status)) active++;
      }
    } finally {
      this.ticking = false;
    }
    if (active > 0) this.follow();
  }

  private async check(build: AppBuild): Promise<AppBuild> {
    const { project, app } = await this.requireApp(build.projectId, build.appDir);
    const result = await this.eas(project, app.appDir, ['build:view', build.id, '--json']);
    const raw = parseBuilds(result.stdout)?.[0];
    if (raw === undefined) throw invalid('buildId', 'eas did not answer with the build.');
    return this.save(
      toAppBuild(raw, { projectId: project.id, appDir: app.appDir }, this.now()),
      true,
      app.name,
    );
  }

  /** Stores what EAS said; a build that just ended is notified once. */
  private async save(build: AppBuild, notify: boolean, appName?: string): Promise<AppBuild> {
    const previous = await this.deps.store.get(build.id);
    const saved = await this.deps.store.save(build);
    const ended =
      previous !== null &&
      ACTIVE_APP_BUILD_STATUSES.includes(previous.status) &&
      !ACTIVE_APP_BUILD_STATUSES.includes(saved.status);
    if (ended && notify) await this.notifyEnded(saved, appName ?? saved.appDir);
    if (previous === null || previous.status !== saved.status) this.changed(saved.projectId);
    return saved;
  }

  private async notifyEnded(build: AppBuild, appName: string): Promise<void> {
    const version = [build.appVersion, build.appBuildVersion && `(${build.appBuildVersion})`]
      .filter(Boolean)
      .join(' ');
    const what = `${appName} · ${build.platform.toLowerCase()}${build.profile ? ` · ${build.profile}` : ''}${version ? ` · ${version}` : ''}`;
    const input: CreateNotificationInput =
      build.status === 'FINISHED'
        ? {
            type: 'ACTION_REQUIRED',
            category: 'APP_BUILD',
            title: 'App build ready to validate',
            message: `${what}. Install it and check it before releasing.`,
          }
        : build.status === 'ERRORED'
          ? {
              type: 'ERROR',
              category: 'APP_BUILD',
              title: 'App build failed',
              message: `${what}: ${build.errorMessage ?? 'EAS reported an error.'}`,
            }
          : {
              type: 'WARNING',
              category: 'APP_BUILD',
              title: 'App build cancelled',
              message: what,
            };
    await this.deps.publish({
      ...input,
      projectId: build.projectId,
      sourceName: appName,
      action: { type: 'app-build', buildId: build.id, projectId: build.projectId },
      dedupeKey: `app-build:${build.id}`,
    });
  }

  // Helpers --------------------------------------------------------------------

  private async eas(
    project: { workspacePath: string },
    appDir: string,
    args: string[],
    timeoutMs = READ_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<EasCliResult> {
    const folder = this.appFolder(project, appDir);
    const located = await this.deps.cli.locate(folder, project.workspacePath);
    if (located === null) throw invalid('cli', 'The eas CLI was not found.');
    const result = await this.deps.cli.run(located.file, args, {
      cwd: folder,
      timeoutMs,
      ...(signal ? { signal } : {}),
    });
    if (signal?.aborted) throw new AtlasError('VALIDATION_FAILED', 'Cancelled.');
    if (result.exitCode !== 0) throw invalid('cli', this.deps.redact(easFailure(result)));
    return result;
  }

  private async version(file: string, cwd: string): Promise<string | null> {
    if (!this.versions.has(file)) {
      const result = await this.deps.cli
        .run(file, ['--version'], { cwd, timeoutMs: CLI_INFO_TIMEOUT_MS })
        .catch(() => null);
      this.versions.set(file, result === null ? null : easVersion(result.stdout));
    }
    return this.versions.get(file) ?? null;
  }

  /** `eas whoami`, cached for a minute (also when unknown, so a hanging CLI is not re-run). */
  private async account(file: string, cwd: string): Promise<AccountStatus> {
    const key = `${file}\n${this.deps.hasToken()}`;
    const cached = this.accounts.get(key);
    if (cached && Date.now() - cached.at < ACCOUNT_CACHE_MS) return cached.status;
    const result = await this.deps.cli
      .run(file, ['whoami'], { cwd, timeoutMs: CLI_INFO_TIMEOUT_MS })
      .catch(() => null);
    const line = result?.exitCode === 0 ? result.stdout.trim().split('\n')[0]?.trim() : null;
    const account = line && /^[\w.@-]{1,100}$/.test(line) ? line : null;
    const status: AccountStatus =
      account !== null
        ? { account, accountState: 'LOGGED_IN' }
        : result !== null && result.exitCode !== 0 && easNotLoggedIn(result)
          ? { account: null, accountState: 'NOT_LOGGED_IN' }
          : { account: null, accountState: 'UNKNOWN' };
    this.accounts.set(key, { at: Date.now(), status });
    return status;
  }

  /**
   * Folders with `eas.json`, up to three levels down, skipping dependencies and output.
   * With a deadline (epoch ms), throws ScanTimeout once it passes, checked between folders.
   */
  private async apps(
    project: { id: string; workspacePath: string },
    deadline?: number,
  ): Promise<ExpoApp[]> {
    const found: ExpoApp[] = [];
    const visit = async (relative: string, depth: number): Promise<void> => {
      if (deadline !== undefined && this.deps.clock.now().getTime() > deadline) {
        throw new ScanTimeout();
      }
      const folder = path.join(project.workspacePath, relative);
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
      if (entries.some((entry) => entry.isFile() && entry.name === 'eas.json')) {
        const app = await this.readApp(project.id, folder, relative);
        if (app !== null) found.push(app);
      }
      if (depth >= SCAN_DEPTH) return;
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name)) {
          continue;
        }
        await visit(relative === '' ? entry.name : `${relative}/${entry.name}`, depth + 1);
      }
    };
    await visit('', 0);
    return found.sort((a, b) => a.appDir.localeCompare(b.appDir));
  }

  private async readApp(
    projectId: string,
    folder: string,
    appDir: string,
  ): Promise<ExpoApp | null> {
    const eas = await readJson(path.join(folder, 'eas.json'));
    const build =
      eas !== null && typeof eas === 'object' ? (eas as { build?: unknown }).build : null;
    const profiles =
      build !== null && typeof build === 'object' && !Array.isArray(build)
        ? Object.keys(build).filter((name) => /^[A-Za-z0-9._-]{1,100}$/.test(name))
        : [];
    const appJson = (await readJson(path.join(folder, 'app.json'))) as {
      expo?: { name?: unknown };
      name?: unknown;
    } | null;
    const name = appJson?.expo?.name ?? appJson?.name;
    return {
      projectId,
      appDir,
      name:
        typeof name === 'string' && name.trim() !== ''
          ? name.trim().slice(0, 80)
          : appDir === ''
            ? path.basename(folder)
            : appDir,
      profiles,
    };
  }

  private async requireApp(projectId: string, appDir: string) {
    const project = await this.requireProject(projectId);
    const app = (await this.apps(project)).find((item) => item.appDir === appDir);
    if (app === undefined) throw invalid('appDir', 'Choose an Expo app of the project.');
    return { project, app };
  }

  private async requireProject(projectId: string) {
    const project = await this.deps.project(projectId);
    if (project === null) throw new AtlasError('PROJECT_NOT_FOUND');
    if (!project.available) throw new AtlasError('PROJECT_PATH_UNAVAILABLE');
    return project;
  }

  private async requireBuild(id: string): Promise<AppBuild> {
    const build = await this.deps.store.get(id);
    if (build === null) throw invalid('buildId', 'The build could not be found. Refresh the list.');
    return build;
  }

  private appFolder(project: { workspacePath: string }, appDir: string): string {
    return appDir === '' ? project.workspacePath : path.join(project.workspacePath, appDir);
  }

  private changed(projectId: string): void {
    try {
      this.deps.onChanged?.(projectId);
    } catch (error) {
      this.deps.logger.warn('App build listener failed', { error: describeError(error) });
    }
  }

  private now(): string {
    return this.deps.clock.now().toISOString();
  }
}

/** Runs `task` for every item, at most `limit` at a time. */
async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++] as T;
      await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

async function readJson(file: string): Promise<unknown> {
  try {
    const text = await readFile(file, 'utf8');
    return text.length > 1024 * 1024 ? null : (JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

/** The INTEGRATION jobs: starting an EAS build the user confirmed (PLAN-069). */
export class AppBuildJobExecutor implements JobExecutor {
  readonly type = 'INTEGRATION' as const;
  readonly cancellable = true;
  readonly retryable = false;
  readonly notifiesOutcome = false;

  constructor(private readonly builds: () => AppBuildService) {}

  duplicateKey(payload: JobPayload): string | null {
    return payload.type === 'INTEGRATION'
      ? `eas-build:${payload.appDir}:${payload.platform}:${payload.profile}`
      : null;
  }

  prepare(request: CreateJobRequest): Promise<PreparedJob> {
    return this.builds().jobPreparation(request);
  }

  execute(context: JobExecutionContext): Promise<JobExecutionResult> {
    return this.builds().runStart(context);
  }
}

export const operatingSystemUser = (): string => {
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
};
