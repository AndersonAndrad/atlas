import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';

// App Builds (PLAN-069) against a fake `eas` in the project's node_modules/.bin.

const FINISHED = '11111111-1111-4111-8111-111111111111';
const QUEUED = '22222222-2222-4222-8222-222222222222';

const build = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  status,
  platform: 'ANDROID',
  buildProfile: 'preview',
  appVersion: '1.2.0',
  appBuildVersion: '3',
  createdAt: '2026-11-28T10:00:00.000Z',
  project: { slug: 'do-for-me', ownerAccount: { name: 'wiiascend' } },
  ...extra,
});

test('lists EAS builds, validates one and queues a new build', async ({ atlas }) => {
  const dir = atlas.workspace('do-for-me');
  const app = path.join(dir, 'apps', 'mobile');
  mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  mkdirSync(app, { recursive: true });
  writeFileSync(
    path.join(app, 'eas.json'),
    JSON.stringify({ build: { preview: {}, production: {} } }),
  );
  writeFileSync(path.join(app, 'app.json'), JSON.stringify({ expo: { name: 'Do For Me' } }));
  const log = path.join(atlas.root, 'eas-calls.txt');
  const list = JSON.stringify([
    build(FINISHED, 'FINISHED', {
      artifacts: { buildUrl: 'https://expo.dev/artifacts/eas/do-for-me.apk' },
    }),
  ]);
  const queued = JSON.stringify([
    build(QUEUED, 'IN_QUEUE', { createdAt: '2026-11-28T11:00:00.000Z' }),
  ]);
  const fake = path.join(dir, 'node_modules', '.bin', 'eas');
  writeFileSync(
    fake,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1" in
  --version) echo 'eas-cli/16.3.1 linux-x64 node-v24'; exit 0 ;;
  whoami) echo 'wiiascend'; exit 0 ;;
  build:list) printf '%s' '${list}'; exit 0 ;;
  build:view) printf '%s' '${JSON.stringify(build(QUEUED, 'IN_QUEUE'))}'; exit 0 ;;
  build) printf '%s' '${queued}'; exit 0 ;;
esac
exit 1
`,
  );
  chmodSync(fake, 0o755);
  atlas.cli('project', 'add', dir);
  const { page } = await atlas.launch();

  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'App Builds' })
    .click();
  const view = page.getByTestId('app-builds-view');
  await expect(view.getByTestId('app-builds-cli')).toContainText('eas 16.3.1 from the project');
  await expect(view.getByTestId('app-builds-cli')).toContainText('logged in as wiiascend');
  // Account-first (PLAN-073): the app is labelled with its project, none picked by hand.
  await expect(view.getByTestId('app-builds-app-project')).toContainText('do-for-me');
  await expect(view.getByTestId('app-builds-overview-error')).toHaveCount(0);
  const ready = view.getByTestId('app-build').filter({ hasText: '1.2.0 (3)' }).first();
  await expect(ready.getByTestId('app-build-status')).toHaveText('Ready', { timeout: 20_000 });

  // Validation before the store: QR code and the checklist.
  await ready.getByRole('button', { expanded: false }).click();
  await ready.getByRole('button', { name: 'QR code' }).click();
  await expect(ready.getByTestId('app-build-qr')).toBeVisible();
  const checklist = ready.getByTestId('app-build-checklist');
  await checklist.getByRole('checkbox', { name: 'Installed on a device' }).click();
  await checklist.getByRole('checkbox', { name: 'Tested the main flows' }).click();
  await checklist.getByRole('checkbox', { name: /Version checked/ }).click();
  await checklist.getByTestId('app-build-checklist-save').click();
  await expect(ready).toContainText('Validated');

  // A new build only after confirming in the dialog.
  await view.getByTestId('app-builds-new').click();
  const dialog = page.getByTestId('app-build-new-dialog');
  await expect(dialog).toContainText('build credits');
  await dialog.getByTestId('app-build-start').click();
  await expect(view.getByTestId('app-build').filter({ hasText: 'In queue' })).toBeVisible({
    timeout: 20_000,
  });
  const calls = readFileSync(log, 'utf8');
  expect(calls).toContain(
    'build --platform android --profile preview --non-interactive --no-wait --json',
  );
});

/** A fake `eas` that logs its calls; `build:list` answers with no builds. */
function fakeEas(file: string, log: string) {
  writeFileSync(
    file,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1" in
  --version) echo 'eas-cli/16.3.1 linux-x64 node-v24'; exit 0 ;;
  whoami) echo 'wiiascend'; exit 0 ;;
  build:list) printf '[]'; exit 0 ;;
esac
exit 1
`,
  );
  chmodSync(file, 0o755);
}

function expoApp(folder: string, name: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'eas.json'), JSON.stringify({ build: { preview: {} } }));
  writeFileSync(path.join(folder, 'app.json'), JSON.stringify({ expo: { name } }));
}

test('shows the account and the apps of every project with none selected', async ({ atlas }) => {
  // The account-wide overview prefers the eas on the PATH (PLAN-070); this one is fake.
  const log = path.join(atlas.root, 'eas-calls.txt');
  fakeEas(path.join(atlas.binDir, 'eas'), log);
  const alpha = atlas.workspace('alpha');
  expoApp(path.join(alpha, 'apps', 'driver'), 'Alpha Driver');
  expoApp(path.join(alpha, 'apps', 'rider'), 'Alpha Rider');
  const beta = atlas.workspace('beta');
  expoApp(beta, 'Beta');
  const plain = atlas.workspace('plain');
  const gone = atlas.workspace('gone');
  for (const dir of [alpha, beta, plain, gone]) atlas.cli('project', 'add', dir);
  // Registered, then its folder disappears: listed as not searched, never an error.
  rmSync(gone, { recursive: true, force: true });
  const { page } = await atlas.launch();

  await expect(page.getByTestId('toolbar-project-name')).toHaveText('No project');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'App Builds' })
    .click();
  const view = page.getByTestId('app-builds-view');
  await expect(view.getByTestId('app-builds-cli')).toContainText('eas 16.3.1 from the system PATH');
  await expect(view.getByTestId('app-builds-cli')).toContainText('logged in as wiiascend');
  await expect(view.getByTestId('app-builds-skipped')).toHaveText(
    'Not searched: gone (unavailable).',
  );
  await expect(view.getByTestId('app-builds-overview-error')).toHaveCount(0);
  // The first app of the first project (by name) is shown until the user picks another.
  await expect(view.getByTestId('app-builds-app-project')).toHaveText('alpha');

  // The apps are chosen in the project picker window, listed under their project (PLAN-087).
  await view.getByTestId('app-builds-app').click();
  const picker = page.getByTestId('project-picker');
  await expect(picker.getByRole('combobox', { name: 'Search apps…' })).toBeFocused();
  await expect(picker.getByRole('group', { name: 'alpha' }).getByRole('option')).toHaveText([
    'Alpha Driverapps/driver',
    'Alpha Riderapps/rider',
  ]);
  await expect(picker.getByRole('group', { name: 'beta' }).getByRole('option')).toHaveText([
    'Beta',
  ]);
  await picker.getByRole('option', { name: 'Beta' }).click();
  await expect(picker).toBeHidden();
  await expect(view.getByTestId('app-builds-app-project')).toHaveText('beta');
  await expect(view.getByText('No builds yet.')).toBeVisible({ timeout: 20_000 });

  // eas ran for the account and for the chosen app's builds, all through the fake.
  const calls = readFileSync(log, 'utf8');
  expect(calls).toContain('whoami');
  expect(calls).toContain('build:list');
});

test('shows a failed overview with Retry instead of hanging', async ({ atlas }) => {
  const { app, page } = await atlas.launch();
  // Only this channel is replaced in the main process: it fails once, then answers.
  await app.evaluate(({ ipcMain }) => {
    const channel = 'atlas:app-builds:account-overview';
    let calls = 0;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          error: { code: 'INTERNAL_ERROR', message: 'ATLAS could not read the Expo account.' },
        };
      }
      return {
        ok: true,
        data: {
          cli: { available: true, location: 'path', version: '16.3.1', reason: null },
          account: 'wiiascend',
          accountState: 'LOGGED_IN',
          hasToken: false,
          apps: [],
          skippedProjects: [],
          truncated: false,
          checkedAt: '2026-11-28T11:00:00.000Z',
        },
      };
    });
  });

  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'App Builds' })
    .click();
  const view = page.getByTestId('app-builds-view');
  const error = view.getByTestId('app-builds-overview-error');
  await expect(error).toContainText('ATLAS could not read the Expo account.');
  await expect(view.getByText('Looking for Expo apps…')).toHaveCount(0);

  await view.getByTestId('app-builds-overview-retry').click();
  await expect(error).toHaveCount(0);
  await expect(view.getByTestId('app-builds-cli')).toContainText('logged in as wiiascend');
  await expect(view.getByText('Register a project first.')).toBeVisible();
});
