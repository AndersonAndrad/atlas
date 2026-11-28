import type { spawn } from 'node:child_process';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  APP_BUILD_STATUSES,
  type AppBuild,
  type AppBuildPlatform,
  type AppBuildStatus,
} from '@atlas/contracts';
import { z } from 'zod';
import { findExecutable } from './preflight-executor.js';
import { startProcessTree } from './process-tree.js';

/** Builds read per app and refresh. */
export const APP_BUILD_LIST_LIMIT = 20;
const MAX_OUTPUT_CHARS = 8 * 1024 * 1024;
const TEXT_MAX = 500;

export interface EasCliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface EasCliRunnerOptions {
  /** The Engine PATH and the login shell's, where a global `eas` is looked up. */
  searchPath: () => Promise<string>;
  /** What a new terminal gets; `eas` is a Node program and needs its PATH. */
  env: () => Record<string, string>;
  platform: NodeJS.Platform;
  /** The EXPO_TOKEN kept in Engine memory, or null to use `eas login`'s session. */
  token: () => string | null;
  spawn?: typeof spawn;
}

/**
 * The project's or the system's `eas` CLI (PLAN-069): looked up in `node_modules/.bin` from
 * the app folder up to the project folder, then on PATH. Never `npx eas-cli@latest`: that
 * would fetch an unreviewed version on every use (CLAUDE.md, exact versions). Runs without a
 * shell, with a timeout and an output limit; the token only reaches its environment.
 */
export class EasCliRunner {
  constructor(private readonly options: EasCliRunnerOptions) {}

  async locate(
    appFolder: string,
    projectFolder: string,
  ): Promise<{ file: string; location: 'project' | 'path' } | null> {
    const folders: string[] = [];
    for (let folder = appFolder; ; folder = path.dirname(folder)) {
      folders.push(path.join(folder, 'node_modules', '.bin'));
      if (folder === projectFolder || path.dirname(folder) === folder) break;
      if (!folder.startsWith(projectFolder)) break;
    }
    const local = await findExecutable('eas', folders.join(path.delimiter), this.options.platform);
    if (local !== null) return { file: local, location: 'project' };
    const global = await this.locateOnPath();
    return global === null ? null : { file: global, location: 'path' };
  }

  /** The `eas` of the PATH only, for the account-wide overview (PLAN-070). */
  async locateOnPath(): Promise<string | null> {
    return findExecutable('eas', await this.options.searchPath(), this.options.platform);
  }

  run(
    file: string,
    args: readonly string[],
    options: { cwd: string; timeoutMs: number; signal?: AbortSignal },
  ): Promise<EasCliResult> {
    const token = this.options.token();
    const env: Record<string, string> = {
      ...this.options.env(),
      // Never a prompt, never colours or spinners in the JSON.
      CI: '1',
      NO_COLOR: '1',
      EXPO_NO_TELEMETRY: '1',
      ...(token === null ? {} : { EXPO_TOKEN: token }),
    };
    return new Promise((resolve) => {
      const output = { out: '', err: '' };
      const decoders = { out: new StringDecoder('utf8'), err: new StringDecoder('utf8') };
      let exitCode: number | null = null;
      let timedOut = false;
      let startError: string | null = null;
      const tree = startProcessTree(
        {
          file,
          args: [...args],
          cwd: options.cwd,
          env,
          platform: this.options.platform,
          ...(this.options.spawn ? { spawn: this.options.spawn } : {}),
        },
        {
          onData: (stream, chunk) => {
            if (output[stream].length < MAX_OUTPUT_CHARS) {
              output[stream] += decoders[stream].write(chunk);
            }
          },
          onExit: (code) => {
            exitCode = code;
          },
          onError: (error) => {
            startError = error.message;
          },
        },
      );
      const timer = setTimeout(() => {
        timedOut = true;
        tree.stop();
      }, options.timeoutMs);
      const onAbort = () => tree.stop();
      if (options.signal?.aborted) onAbort();
      else options.signal?.addEventListener('abort', onAbort, { once: true });
      void tree.finished.then(() => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        resolve({
          exitCode: timedOut ? null : exitCode,
          stdout: output.out + decoders.out.end(),
          stderr: startError ?? output.err + decoders.err.end(),
          timedOut,
        });
      });
    });
  }
}

// EAS answers ------------------------------------------------------------------

const Text = z.string().max(TEXT_MAX * 20);
const RawBuildSchema = z.object({
  id: z.uuid(),
  status: z.string().max(40),
  platform: z.string().max(20),
  buildProfile: Text.nullish(),
  appVersion: Text.nullish(),
  appBuildVersion: Text.nullish(),
  distribution: Text.nullish(),
  gitCommitHash: Text.nullish(),
  gitCommitMessage: Text.nullish(),
  createdAt: z.string().max(64),
  completedAt: z.string().max(64).nullish(),
  artifacts: z
    .object({ buildUrl: Text.nullish(), applicationArchiveUrl: Text.nullish() })
    .nullish(),
  error: z.object({ message: Text.nullish(), errorCode: Text.nullish() }).nullish(),
  project: z
    .object({
      slug: Text.nullish(),
      ownerAccount: z.object({ name: Text.nullish() }).nullish(),
    })
    .nullish(),
});
type RawBuild = z.infer<typeof RawBuildSchema>;

// eslint-disable-next-line no-control-regex -- removing control characters is the point.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]+/g;

function clean(value: string | null | undefined, max = TEXT_MAX): string | null {
  if (value == null) return null;
  const text = value.replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function httpsUrl(value: string | null | undefined): string | null {
  if (value == null) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === ''
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function isoDate(value: string | null | undefined): string | null {
  if (value == null) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** The JSON value in a CLI's standard output, even after a warning line. */
export function jsonOutput(stdout: string): unknown {
  const start = stdout.search(/[[{]/);
  if (start === -1) return null;
  try {
    return JSON.parse(stdout.slice(start)) as unknown;
  } catch {
    return null;
  }
}

export function toAppBuild(
  raw: RawBuild,
  owner: { projectId: string; appDir: string },
  checkedAt: string,
): AppBuild {
  const status = raw.status.toUpperCase();
  const platform = raw.platform.toUpperCase() === 'IOS' ? 'IOS' : 'ANDROID';
  const account = clean(raw.project?.ownerAccount?.name, 100);
  const slug = clean(raw.project?.slug, 100);
  return {
    id: raw.id,
    projectId: owner.projectId,
    appDir: owner.appDir,
    platform: platform satisfies AppBuildPlatform,
    profile: clean(raw.buildProfile, 100),
    // An unknown status is treated as still running; old builds stop being checked anyway.
    status: (APP_BUILD_STATUSES as readonly string[]).includes(status)
      ? (status as AppBuildStatus)
      : 'IN_PROGRESS',
    appVersion: clean(raw.appVersion, 50),
    appBuildVersion: clean(raw.appBuildVersion, 50),
    distribution: clean(raw.distribution, 30),
    gitCommitHash: clean(raw.gitCommitHash, 64),
    gitCommitMessage: clean(raw.gitCommitMessage, 200),
    createdAt: isoDate(raw.createdAt) ?? checkedAt,
    completedAt: isoDate(raw.completedAt),
    artifactUrl: httpsUrl(raw.artifacts?.buildUrl ?? raw.artifacts?.applicationArchiveUrl),
    pageUrl:
      account === null || slug === null
        ? null
        : `https://expo.dev/accounts/${encodeURIComponent(account)}/projects/${encodeURIComponent(slug)}/builds/${raw.id}`,
    errorMessage: clean(raw.error?.message),
    validation: null,
    checkedAt,
  };
}

/** Builds in `eas build:list --json`, `build:view --json` or `build --json`; invalid ones skipped. */
export function parseBuilds(stdout: string): RawBuild[] | null {
  const value = jsonOutput(stdout);
  if (value === null) return null;
  const list = Array.isArray(value) ? value : [value];
  return list
    .slice(0, 100)
    .map((item) => RawBuildSchema.safeParse(item))
    .filter((result) => result.success)
    .map((result) => result.data);
}

/** `eas --version` prints e.g. "eas-cli/16.3.1 darwin-arm64 node-v22.11.0". */
export function easVersion(stdout: string): string | null {
  return /eas-cli\/(\d+\.\d+\.\d+[^\s]*)/.exec(stdout)?.[1] ?? null;
}

/** eas answered that no account is logged in. */
export function easNotLoggedIn(result: EasCliResult): boolean {
  return (
    !result.timedOut && /not logged in|log in|login/i.test(`${result.stderr}\n${result.stdout}`)
  );
}

/** The short reason of a failed `eas` call, never its whole output. */
export function easFailure(result: EasCliResult): string {
  if (result.timedOut) return 'eas did not answer in time.';
  const text = `${result.stderr}\n${result.stdout}`;
  if (easNotLoggedIn(result)) {
    return 'eas is not logged in. Run "eas login" in a terminal, or save an access token.';
  }
  const line = text
    .split('\n')
    .map((item) => item.replace(UNSAFE, ' ').trim())
    .filter((item) => item !== '' && !/^\s*at /.test(item))
    .at(-1);
  return line ? `eas failed: ${line.slice(0, 300)}` : `eas exited with code ${result.exitCode}.`;
}
