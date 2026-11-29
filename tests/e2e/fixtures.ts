import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  _electron as electron,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const desktopDir = path.join(root, 'apps/desktop');
const cliEntry = path.join(root, 'apps/cli/dist/index.js');
const electronPath = createRequire(path.join(desktopDir, 'package.json'))(
  'electron',
) as unknown as string;

export interface AtlasHarness {
  /** Isolated temporary root; nothing outside it is touched. */
  root: string;
  /** First directory on the PATH of the app and its shells, for fake CLIs. */
  binDir: string;
  dataDir: string;
  /** Creates a workspace directory, optionally with a minimal Git repository. */
  workspace(name: string, options?: { git?: string }): string;
  /** Runs the real CLI against the same isolated data directory. */
  cli(...args: string[]): string;
  /** `env` adds variables to the app's environment, e.g. those `pnpm dev` sets. */
  launch(options?: {
    env?: Record<string, string>;
  }): Promise<{ app: ElectronApplication; page: Page }>;
  /** Makes the next native directory picker return `directory` (or cancel when undefined). */
  stubDirectoryPicker(app: ElectronApplication, directory: string | undefined): Promise<void>;
  /** Answers native message boxes (the quit confirmation) with the given button index. */
  stubMessageBox(app: ElectronApplication, response: number): Promise<void>;
  /** Triggers an application menu item, i.e. its keyboard shortcut. */
  menu(app: ElectronApplication, id: string): Promise<void>;
}

export const test = base.extend<{ atlas: AtlasHarness }>({
  // eslint-disable-next-line no-empty-pattern
  atlas: async ({}, use) => {
    const tempRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'atlas-e2e-')));
    const dataDir = path.join(tempRoot, 'data');
    const apps: ElectronApplication[] = [];
    // Inherit the environment, but never a dev-server URL or the user's provider profile
    // folders (CLAUDE_CONFIG_DIR, CODEX_HOME), and isolate all ATLAS data.
    // Shells run with an empty HOME and plain bash so no user dotfiles are loaded.
    const home = path.join(tempRoot, 'home');
    mkdirSync(home);
    const binDir = path.join(tempRoot, 'bin');
    mkdirSync(binDir);
    const env = Object.fromEntries(
      Object.entries({
        ...process.env,
        ATLAS_DATA_DIR: dataDir,
        HOME: home,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
        SHELL: '/bin/bash',
        BASH_SILENCE_DEPRECATION_WARNING: '1',
        ZDOTDIR: home,
        // Windows stay hidden and never take focus, so a run does not disturb the developer.
        // ATLAS_E2E_BACKGROUND=0 shows them again, e.g. to watch a failing test.
        ATLAS_E2E_BACKGROUND: process.env.ATLAS_E2E_BACKGROUND ?? '1',
      }).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined &&
          !['ELECTRON_RENDERER_URL', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'].includes(entry[0]),
      ),
    );

    const harness: AtlasHarness = {
      root: tempRoot,
      binDir,
      dataDir,
      workspace(name, options = {}) {
        const dir = path.join(tempRoot, 'workspaces', name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
        if (options.git) {
          mkdirSync(path.join(dir, '.git'));
          writeFileSync(path.join(dir, '.git', 'HEAD'), `ref: refs/heads/${options.git}\n`);
        }
        return dir;
      },
      cli: (...args) => execFileSync(process.execPath, [cliEntry, ...args], { env }).toString(),
      async launch(options = {}) {
        const app = await electron.launch({
          executablePath: electronPath,
          // The fake HOME has no keychain; without a mock one macOS asks to create it.
          args: ['--use-mock-keychain', desktopDir],
          env: { ...env, ...options.env },
        });
        apps.push(app);
        // Quitting with running terminals asks first; tests confirm unless they override it.
        await harness.stubMessageBox(app, 0);
        const page = await app.firstWindow();
        await page.waitForLoadState('domcontentloaded');
        return { app, page };
      },
      async stubDirectoryPicker(app, directory) {
        await app.evaluate(({ dialog }, selected) => {
          dialog.showOpenDialog = (async () =>
            selected === undefined
              ? { canceled: true, filePaths: [] }
              : { canceled: false, filePaths: [selected] }) as typeof dialog.showOpenDialog;
        }, directory);
      },
      async stubMessageBox(app, response) {
        await app.evaluate(({ dialog }, answer) => {
          dialog.showMessageBox = (async () => ({
            response: answer,
            checkboxChecked: false,
          })) as unknown as typeof dialog.showMessageBox;
        }, response);
      },
      async menu(app, id) {
        await app.evaluate(({ Menu }, itemId) => {
          const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
          if (!item) throw new Error(`Menu item ${itemId} not found`);
          item.click();
        }, id);
      },
    };

    await use(harness);

    for (const app of apps) await app.close().catch(() => undefined);
    rmSync(tempRoot, { recursive: true, force: true });
  },
});

export { expect } from '@playwright/test';

/** Opens the Projects drawer from its button in the Terminals view (PLAN-052). */
export async function openProjectsDrawer(page: Page) {
  const drawer = page.getByTestId('projects-drawer');
  if (!(await drawer.isVisible())) {
    await page.getByRole('button', { name: 'Show projects panel' }).click();
  }
  await drawer.waitFor();
  return drawer;
}

/** Expands a project in the Projects drawer and returns its list of actions (PLAN-052). */
export async function projectActions(page: Page, projectName: string) {
  const drawer = await openProjectsDrawer(page);
  const trigger = drawer
    .getByTestId('drawer-project')
    .filter({ hasText: projectName })
    .getByRole('button', { name: projectName, exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  return drawer.getByRole('list', { name: `Actions for ${projectName}` });
}

/** Opens a terminal in a project from its actions in the Projects drawer (PLAN-023, PLAN-052). */
export async function openProjectTerminal(page: Page, projectName: string): Promise<void> {
  const actions = await projectActions(page, projectName);
  await actions.getByRole('button', { name: 'Open terminal' }).click();
  await page.getByTestId('projects-drawer').waitFor({ state: 'hidden' });
}
