import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
