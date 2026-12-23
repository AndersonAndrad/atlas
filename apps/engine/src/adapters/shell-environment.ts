import path from 'node:path';
import type { EnvironmentProvider, ShellEnvironmentTarget } from '@atlas/terminal';

/** Variables that configure Electron or Node.js itself and must not leak into user shells. */
const BLOCKED_PREFIXES = ['ELECTRON_', 'CHROME_', 'VSCODE_'];
/** Set per terminal by ATLAS; inherited values (ATLAS started from an ATLAS terminal) are dropped. */
const ATLAS_TERMINAL_VARIABLES = [
  'ATLAS_PROJECT_ID',
  'ATLAS_PROJECT_DIR',
  'ATLAS_PROJECT_CONFIG',
  'ATLAS_CONTEXT_FILE',
  'ATLAS_TERMINAL_ID',
  'ATLAS_EVENTS_DIR',
  'ATLAS_RUN_SEED',
  'ATLAS_CHECKPOINT_FILE',
  'ATLAS_BIN',
  'ATLAS_ZDOTDIR',
  'ATLAS_USER_ZDOTDIR',
  'BASH_FUNC___atlas_path_first%%',
];
const BLOCKED_NAMES = new Set([
  ...ATLAS_TERMINAL_VARIABLES,
  'NODE_OPTIONS',
  'NODE_CHANNEL_FD',
  'NODE_UNIQUE_ID',
  'ORIGINAL_XDG_CURRENT_DESKTOP',
]);

/** Set by npm, pnpm and Corepack for the script they run (e.g. `pnpm dev`), on top of `npm_*`. */
const SCRIPT_RUNNER_NAMES = new Set([
  'INIT_CWD',
  'NODE',
  'PNPM_SCRIPT_SRC_DIR',
  'COREPACK_ROOT',
  'COREPACK_ENABLE_AUTO_PIN',
  'COREPACK_ENABLE_DOWNLOAD_PROMPT',
]);
const SCRIPT_RUNNER_PREFIXES = ['npm_', 'pnpm_'];

const isScriptRunnerVariable = (name: string) =>
  SCRIPT_RUNNER_NAMES.has(name) || SCRIPT_RUNNER_PREFIXES.some((prefix) => name.startsWith(prefix));

/**
 * The `node_modules/.bin` folders a package manager prepends to PATH for a script: one per
 * folder from the package up to the root, plus its node-gyp shims.
 */
function withoutScriptRunnerPath(pathValue: string, packageDir: string | undefined): string {
  const added = new Set<string>();
  if (packageDir !== undefined) {
    for (let dir = path.resolve(packageDir); ; dir = path.dirname(dir)) {
      added.add(path.join(dir, 'node_modules', '.bin'));
      if (path.dirname(dir) === dir) break;
    }
  }
  return pathValue
    .split(path.delimiter)
    .filter((entry) => !added.has(entry) && !/[\\/]node-gyp-bin$/.test(entry))
    .join(path.delimiter);
}

/**
 * Variables ATLAS's own development tooling sets. They describe ATLAS, not the user's
 * projects, and break their tools in terminals, commit checks and Git hooks:
 * - `pnpm dev` runs electron-vite, which sets NODE_ENV=development and NODE_ENV_ELECTRON_VITE
 *   (breaks `next build`);
 * - the package manager running that script exports ATLAS's own npm configuration as
 *   `npm_config_*` (e.g. engine-strict=true from ATLAS's .npmrc, which makes `npm install`
 *   refuse packages in other projects), `npm_package_*`, `npm_lifecycle_*` and similar, and
 *   puts ATLAS's `node_modules/.bin` folders on PATH.
 * A value the user's shell profile sets is recreated by the shell.
 */
export function withoutDevToolingVariables<T extends Record<string, string | undefined>>(
  env: T,
): T {
  let result: Record<string, string | undefined> = env;
  if (result.NODE_ENV_ELECTRON_VITE !== undefined) {
    const { NODE_ENV: _nodeEnv, NODE_ENV_ELECTRON_VITE: _tooling, ...rest } = result;
    result = rest;
  }
  if (result.npm_lifecycle_event !== undefined) {
    const packageJson = result.npm_package_json;
    const packageDir = packageJson !== undefined ? path.dirname(packageJson) : result.INIT_CWD;
    result = Object.fromEntries(
      Object.entries(result).filter(([name]) => !isScriptRunnerVariable(name)),
    );
    if (result.PATH !== undefined) result.PATH = withoutScriptRunnerPath(result.PATH, packageDir);
  }
  return result as T;
}

export interface ShellEnvironmentOptions {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  appVersion: string;
  /** Extra variables for a specific terminal, applied last (e.g. ATLAS project config). */
  terminalVariables?: (
    terminal: ShellEnvironmentTarget,
    base: Record<string, string>,
  ) => Record<string, string>;
}

/** Builds the environment of new shells from the Engine's environment. */
export class ShellEnvironment implements EnvironmentProvider {
  constructor(private readonly options: ShellEnvironmentOptions) {}

  shellEnvironment(terminal?: ShellEnvironmentTarget): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(withoutDevToolingVariables(this.options.env))) {
      if (value === undefined) continue;
      if (BLOCKED_NAMES.has(name) || BLOCKED_PREFIXES.some((prefix) => name.startsWith(prefix))) {
        continue;
      }
      env[name] = value;
    }
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.TERM_PROGRAM = 'ATLAS';
    env.TERM_PROGRAM_VERSION = this.options.appVersion;
    // Apps launched from the macOS Finder get no locale; shells then mangle UTF-8.
    if (this.options.platform === 'darwin' && !env.LANG && !env.LC_ALL && !env.LC_CTYPE) {
      env.LANG = 'en_US.UTF-8';
    }
    if (terminal !== undefined && this.options.terminalVariables) {
      Object.assign(env, this.options.terminalVariables(terminal, env));
    }
    return env;
  }
}
