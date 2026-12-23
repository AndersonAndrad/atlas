import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openProjectTerminal, test } from './fixtures';

const tabs = (page: Page) => page.getByTestId('terminal-tab');

/** Writes a lifecycle event exactly as the Claude Code wrapper does (PLAN-021). */
function wrapperEvent(
  dataDir: string,
  event: {
    kind: 'start' | 'end';
    run: string;
    terminalId: string;
    projectId: string;
    exitCode?: number | null;
  },
) {
  writeFileSync(
    path.join(dataDir, 'context', 'events', `${event.run}.${event.kind}.json`),
    JSON.stringify({
      event: event.kind,
      provider: 'claude',
      run: event.run,
      terminalId: event.terminalId,
      projectId: event.projectId,
      exitCode: event.kind === 'end' ? (event.exitCode ?? 0) : null,
      head: '',
    }),
  );
}

test('terminal tabs show AI work, keep results pending until reviewed, and survive a restart', async ({
  atlas,
}) => {
  const { project } = JSON.parse(atlas.cli('project', 'add', atlas.workspace('api'), '--json')) as {
    project: { id: string };
  };
  const first = await atlas.launch();
  let page = first.page;
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'Terminals' })
    .click();
  await openProjectTerminal(page, 'api');
  await expect(tabs(page)).toHaveCount(1);
  const tab = tabs(page).first();
  const terminalId = (await tab.getAttribute('data-session-id'))!;
  const status = tab.getByTestId('terminal-status');

  // A live shell alone is neutral, never green.
  await expect(status).toHaveAttribute('data-status', 'RUNNING');
  await expect(status).toHaveAttribute('data-indicator', 'IDLE');

  wrapperEvent(atlas.dataDir, {
    kind: 'start',
    run: '20261027T120001-1001',
    terminalId,
    projectId: project.id,
  });
  await expect(status).toHaveAttribute('data-indicator', 'AI_RUNNING', { timeout: 10_000 });
  await expect(status).toContainText('Claude is running');

  wrapperEvent(atlas.dataDir, {
    kind: 'end',
    run: '20261027T120001-1001',
    terminalId,
    projectId: project.id,
  });
  await expect(status).toHaveAttribute('data-indicator', 'ATTENTION_REQUIRED', { timeout: 10_000 });
  await expect(status).toContainText('review pending');

  // Explicit review from the tab's context menu turns it green.
  await tab.getByRole('tab').click({ button: 'right' });
  await page
    .getByTestId('terminal-tab-menu')
    .getByRole('menuitem', { name: /Mark .* as reviewed/ })
    .click();
  await expect(status).toHaveAttribute('data-indicator', 'REVIEWED');

  // A failing run is red, and stays pending across a restart (the shell itself does not survive).
  wrapperEvent(atlas.dataDir, {
    kind: 'start',
    run: '20261027T120002-1002',
    terminalId,
    projectId: project.id,
  });
  wrapperEvent(atlas.dataDir, {
    kind: 'end',
    run: '20261027T120002-1002',
    terminalId,
    projectId: project.id,
    exitCode: 1,
  });
  await expect(status).toHaveAttribute('data-indicator', 'FAILED', { timeout: 10_000 });
  await expect(
    page.getByTestId('terminal-pane').first().getByTestId('mark-reviewed'),
  ).toBeVisible();

  await first.app.close();
  ({ page } = await atlas.launch());
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'Terminals' })
    .click();
  const restored = tabs(page).first().getByTestId('terminal-status');
  await expect(restored).toHaveAttribute('data-indicator', 'DISCONNECTED', { timeout: 10_000 });
  await expect(restored).toHaveAttribute('data-pending-review', 'true');
  await expect(restored).toContainText('Claude failed (exit 1)');

  await page.getByTestId('terminal-pane').first().getByTestId('mark-reviewed').click();
  await expect(restored).toHaveAttribute('data-pending-review', 'false');
});

/** Writes a turn exactly as the ATLAS Claude Code hook does (PLAN-089). */
function turnEvent(
  dataDir: string,
  event: { run: string; terminalId: string; projectId: string; phase: string },
) {
  writeFileSync(
    path.join(dataDir, 'context', 'events', `${event.run}.turn.json`),
    JSON.stringify({
      event: 'turn',
      provider: 'claude',
      run: event.run,
      terminalId: event.terminalId,
      projectId: event.projectId,
      phase: event.phase,
    }),
  );
}

test('terminal tabs show a new Claude Code answer until the tab is opened (PLAN-089)', async ({
  atlas,
}) => {
  const { project } = JSON.parse(atlas.cli('project', 'add', atlas.workspace('api'), '--json')) as {
    project: { id: string };
  };
  const { page } = await atlas.launch();
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'Terminals' })
    .click();
  await openProjectTerminal(page, 'api');
  await openProjectTerminal(page, 'api');
  await expect(tabs(page)).toHaveCount(2);
  const claudeTab = tabs(page).first();
  const terminalId = (await claudeTab.getAttribute('data-session-id'))!;
  const status = claudeTab.getByTestId('terminal-status');
  // The second terminal is the one shown.
  await expect(tabs(page).nth(1).getByRole('tab')).toHaveAttribute('aria-selected', 'true');

  const run = '20261218T120001-1001';
  const ids = { run, terminalId, projectId: project.id };
  wrapperEvent(atlas.dataDir, { ...ids, kind: 'start' });
  turnEvent(atlas.dataDir, { ...ids, phase: 'working' });
  await expect(status).toHaveAttribute('data-indicator', 'AI_RUNNING', { timeout: 10_000 });
  await expect(status).toContainText('Claude is working');

  turnEvent(atlas.dataDir, { ...ids, phase: 'responded' });
  await expect(status).toHaveAttribute('data-indicator', 'AI_RESPONDED', { timeout: 10_000 });
  await expect(status).toContainText('New response');

  // Opening the tab shows the answer: the badge goes, the session stays open.
  await claudeTab.getByRole('tab').click();
  await expect(status).toHaveAttribute('data-indicator', 'AI_IDLE');

  // A permission request is shown even on the tab the user looks at.
  turnEvent(atlas.dataDir, { ...ids, phase: 'waiting' });
  await expect(status).toHaveAttribute('data-indicator', 'AI_WAITING', { timeout: 10_000 });
  await expect(status).toContainText('asking for your permission');

  // An answer in the tab the user looks at is seen at once.
  turnEvent(atlas.dataDir, { ...ids, phase: 'responded' });
  await expect(status).toHaveAttribute('data-turn', 'RESPONDED', { timeout: 10_000 });
  await expect(status).toHaveAttribute('data-indicator', 'AI_IDLE');

  wrapperEvent(atlas.dataDir, { ...ids, kind: 'end' });
  await expect(status).toHaveAttribute('data-indicator', 'ATTENTION_REQUIRED', { timeout: 10_000 });
});

test('on Windows the claude command reports its turns to the tab (PLAN-091)', async ({ atlas }) => {
  test.skip(process.platform !== 'win32', 'The .cmd wrapper exists only on Windows.');
  // A fake Claude Code that runs the hooks ATLAS gives it, as the real one does.
  writeFileSync(
    path.join(atlas.binDir, 'fake-claude.mjs'),
    `import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const { hooks } = JSON.parse(readFileSync(process.argv[process.argv.indexOf('--settings') + 1], 'utf8'));
const fire = (event) => { const [hook] = hooks[event][0].hooks; spawnSync(hook.command, hook.args); };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
fire('UserPromptSubmit');
await wait(8000);
fire('Stop');
await wait(8000);
`,
  );
  writeFileSync(
    path.join(atlas.binDir, 'claude.cmd'),
    '@echo off\r\nnode "%~dp0fake-claude.mjs" %*\r\n',
  );
  atlas.cli('project', 'add', atlas.workspace('api'));
  const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  // Without the developer's own folders, so the real Claude Code is never started.
  const { page } = await atlas.launch({
    env: {
      PATH: [
        atlas.binDir,
        path.dirname(process.execPath),
        system,
        path.join(system, 'WindowsPowerShell', 'v1.0'),
      ].join(path.delimiter),
    },
  });
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'Terminals' })
    .click();
  await openProjectTerminal(page, 'api');
  const status = tabs(page).first().getByTestId('terminal-status');
  await expect(page.locator('.xterm-screen').first()).toContainText('PS ', { timeout: 20_000 });
  await page.locator('.xterm-screen').first().click();
  await page.keyboard.type('claude');
  await page.keyboard.press('Enter');
  await expect(status).toHaveAttribute('data-turn', 'WORKING', { timeout: 10_000 });
  // Look at another terminal while Claude Code works.
  await openProjectTerminal(page, 'api');
  await expect(status).toHaveAttribute('data-indicator', 'AI_RESPONDED', { timeout: 15_000 });
  await expect(status).toHaveAttribute('data-indicator', 'ATTENTION_REQUIRED', { timeout: 15_000 });
});
