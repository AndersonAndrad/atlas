import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// Parallel waves and the Agents console (SDD-028), against a fake Claude Code: a read-only
// leader that puts two agents in wave 1, and two interactive members. No real provider runs.

const CLAUDE_HELP =
  '--restricted --tools --allowedTools --permission-mode dontAsk --strict-mcp-config --no-session-persistence --output-format --json-schema';

const PLAN = {
  summary: 'Two agents work at the same time on different files.',
  agents: [
    {
      role: 'backend',
      reason: 'The Engine stores the preference.',
      brief: 'MARK-ALPHA Implement the store.',
      wave: 1,
      tasks: [
        {
          title: 'Store the preference',
          objective: 'Persist it per project.',
          acceptanceCriteria: [],
          files: ['src/prefs.ts'],
        },
      ],
    },
    {
      role: 'qa',
      reason: 'It must be tested.',
      brief: 'MARK-BETA Write the tests.',
      wave: 1,
      tasks: [
        {
          title: 'Test it',
          objective: 'Cover the store.',
          acceptanceCriteria: [],
          files: ['tests/prefs.test.ts'],
        },
      ],
    },
  ],
  risks: [],
  questions: [],
};

/**
 * A fake `claude`. With `-p` it is the leader and prints the plan. As a member, the first
 * agent (MARK-ALPHA) waits for one line typed in its terminal, records it and ends; the second
 * (MARK-BETA) never reads input and ends with the code written to `betaExit` once it exists.
 */
function fakeClaude(binDir: string, root: string) {
  const alphaAnswer = path.join(root, 'alpha-answer.txt');
  const betaAnswer = path.join(root, 'beta-answer.txt');
  const betaExit = path.join(root, 'beta-exit');
  const result = {
    type: 'result',
    subtype: 'success',
    is_error: false,
    structured_output: PLAN,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
  const file = path.join(binDir, 'claude');
  writeFileSync(
    file,
    `#!/bin/sh
case "$*" in "--help") printf '%s\\n' '${CLAUDE_HELP}'; exit 0 ;; esac
for arg in "$@"; do
  if [ "$arg" = "-p" ]; then cat > /dev/null; printf '%s' '${JSON.stringify(result)}'; exit 0; fi
done
case "$*" in
  *MARK-ALPHA*)
    echo "ALPHA READY"
    read -r line
    printf '%s' "$line" > "${alphaAnswer}"
    echo "ALPHA GOT $line"
    exit 0 ;;
  *MARK-BETA*)
    echo "BETA READY"
    while [ ! -f "${betaExit}" ]; do sleep 0.2; done
    exit "$(cat "${betaExit}")" ;;
esac
exit 0
`,
  );
  chmodSync(file, 0o755);
  return { alphaAnswer, betaAnswer, betaExit };
}

const nav = (page: Page, name: RegExp | string) =>
  page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name, exact: typeof name === 'string' });

test('runs a two-member wave in the Agents console and answers one member from its tile', async ({
  atlas,
}) => {
  test.setTimeout(120_000);
  const dir = atlas.workspace('shop');
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src', 'prefs.ts'), 'export {};\n');
  atlas.cli('project', 'add', dir);
  const fake = fakeClaude(atlas.binDir, atlas.root);
  const { app, page } = await atlas.launch();
  // Wide enough for the sidebar to show its labels and count badges.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900);
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1440);

  // The leader's plan: both agents in wave 1, shown and editable in the plan view.
  await nav(page, 'AI Team').click();
  const view = page.getByTestId('team-view');
  await view.getByTestId('team-new-request').click();
  const form = view.getByTestId('team-request-form');
  await form.getByLabel('Title').fill('Preferences');
  await form.getByLabel('What do you need?').fill('Store a preference and test it.');
  await form.getByTestId('team-request-analyze').click();
  const plan = view.getByTestId('team-plan');
  await expect(plan).toContainText('The leader recommends 2 agents', { timeout: 20_000 });
  const waves = plan.getByTestId('team-plan-wave');
  await expect(waves).toHaveCount(2);
  await expect(waves.nth(0)).toHaveText('Wave 1');
  await expect(waves.nth(1)).toHaveText('Wave 1');
  // The user may run an agent alone, and change their mind before running.
  await waves.nth(1).click();
  await page.getByRole('option', { name: 'Alone' }).click();
  await expect(waves.nth(1)).toHaveText('Alone');
  await waves.nth(1).click();
  await page.getByRole('option', { name: 'Wave 1' }).click();
  await expect(waves.nth(1)).toHaveText('Wave 1');
  await expect(plan.getByTestId('team-plan-wave-warning')).toHaveCount(0);
  await plan.getByTestId('team-plan-run').click();
  await expect(view.getByTestId('team-request-status')).not.toHaveText('Plan ready', {
    timeout: 20_000,
  });

  // Both members run at the same time, side by side in the Agents console.
  await nav(page, /^Agents/).click();
  const agents = page.getByTestId('agents-view');
  const tiles = agents.getByTestId('agents-tile');
  await expect(tiles).toHaveCount(2, { timeout: 30_000 });
  const alpha = agents.locator('[data-testid="agents-tile"][data-stage-index="0"]');
  const beta = agents.locator('[data-testid="agents-tile"][data-stage-index="1"]');
  await expect(alpha).toHaveAttribute('data-status', 'RUNNING', { timeout: 30_000 });
  await expect(beta).toHaveAttribute('data-status', 'RUNNING');
  await expect(alpha.getByTestId('agents-tile-wave')).toHaveText('Wave 1');
  await expect(beta.getByTestId('agents-tile-wave')).toHaveText('Wave 1');
  await expect(alpha).toHaveAttribute('data-live', 'true');
  await expect(beta).toHaveAttribute('data-live', 'true');
  await expect(alpha.locator('.xterm-rows')).toContainText('ALPHA READY', { timeout: 30_000 });
  await expect(beta.locator('.xterm-rows')).toContainText('BETA READY', { timeout: 30_000 });

  // Typing goes to the focused tile only.
  await alpha.locator('.xterm-screen').click();
  await page.keyboard.type('hello-alpha');
  await page.keyboard.press('Enter');
  await expect.poll(() => existsSync(fake.alphaAnswer), { timeout: 20_000 }).toBe(true);
  expect(readFileSync(fake.alphaAnswer, 'utf8')).toBe('hello-alpha');
  expect(existsSync(fake.betaAnswer)).toBe(false);
  await expect(alpha).toHaveAttribute('data-status', 'SUCCEEDED', { timeout: 30_000 });
  // Its sibling still runs: the wave waits for it.
  await expect(beta).toHaveAttribute('data-status', 'RUNNING');
  await expect(agents.getByTestId('agents-team-status')).not.toContainText(/paused/i);

  // Leaving the console never stops a member.
  await nav(page, 'AI Team').click();
  await expect(agents).toBeHidden();
  await nav(page, /^Agents/).click();
  await expect(beta).toHaveAttribute('data-status', 'RUNNING');
  await expect(beta.locator('.xterm-rows')).toContainText('BETA READY', { timeout: 30_000 });

  // The sibling fails: the wave ended, the team pauses and the member needs a decision.
  writeFileSync(fake.betaExit, '3');
  await expect(beta).toHaveAttribute('data-status', 'FAILED', { timeout: 30_000 });
  await expect(beta).toHaveAttribute('data-needs-action', 'true');
  await expect(beta.getByTestId('agents-tile-attention')).toHaveText('Needs a decision');
  await expect(beta.getByTestId('agents-tile-retry')).toBeVisible();
  await expect(alpha).toHaveAttribute('data-needs-action', 'false');
  await expect(page.getByTestId('agents-attention-count')).toHaveText('1');
  await expect(agents.getByTestId('agents-team-pause')).toBeVisible();

  // Retrying from the tile runs that member again; the badge goes away while it runs.
  writeFileSync(fake.betaExit, '0');
  await beta.getByTestId('agents-tile-retry').click();
  await expect(page.getByTestId('agents-attention-count')).toHaveCount(0, { timeout: 30_000 });
  await expect(agents.getByTestId('agents-team-status')).toContainText(/review/i, {
    timeout: 30_000,
  });
});
