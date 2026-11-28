import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';

// AI Team (PLAN-066): a request saved for later, a read-only leader that plans two agents,
// an AI instance per agent and the team started, against a fake Claude Code.

const CLAUDE_HELP =
  '--restricted --tools --allowedTools --permission-mode dontAsk --strict-mcp-config --no-session-persistence --output-format --json-schema';

const PLAN = {
  summary: 'Two agents: one builds the feature, one tests it.',
  agents: [
    {
      role: 'backend',
      reason: 'The Engine stores the preference.',
      brief: 'Implement the store in src/prefs.ts.',
      tasks: [
        {
          title: 'Store the preference',
          objective: 'Persist it per project.',
          acceptanceCriteria: ['It survives a restart'],
          files: ['src/prefs.ts', '../outside.txt'],
        },
      ],
    },
    {
      role: 'qa',
      reason: 'It must be tested.',
      brief: 'Write the tests.',
      tasks: [
        { title: 'Test it', objective: 'Cover the store.', acceptanceCriteria: [], files: [] },
      ],
    },
  ],
  risks: ['Existing settings must keep working.'],
  questions: [],
};

/** A fake `claude` that answers `--help`, records how it ran and prints the leader's plan. */
function fakeClaude(binDir: string, root: string) {
  const args = path.join(root, 'claude-args.txt');
  const stdin = path.join(root, 'claude-stdin.txt');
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
printf '%s\\n' "$@" > "${args}"
cat > "${stdin}"
printf '%s' '${JSON.stringify(result)}'
exit 0
`,
  );
  chmodSync(file, 0o755);
  return { args, stdin };
}

test('plans a request with a read-only leader and starts the chosen agents', async ({ atlas }) => {
  const dir = atlas.workspace('shop');
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src', 'prefs.ts'), 'export {};\n');
  atlas.cli('project', 'add', dir);
  const fake = fakeClaude(atlas.binDir, atlas.root);
  const { page } = await atlas.launch();

  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'AI Team' })
    .click();
  const view = page.getByTestId('team-view');

  // Saved for later: nothing runs.
  await view.getByTestId('team-new-request').click();
  const form = view.getByTestId('team-request-form');
  // The only project is chosen in the form (PLAN-071).
  await expect(form.getByTestId('team-request-project')).toHaveText('shop');
  await form.getByLabel('Title').fill('Notification preferences');
  await form.getByLabel('What do you need?').fill('Store a preference. token=ghp_secretvalue123');
  await form.getByTestId('team-request-save').click();
  const item = view
    .getByTestId('team-request-item')
    .filter({ hasText: 'Notification preferences' });
  await expect(item).toContainText('Draft');
  expect(existsSync(fake.stdin)).toBe(false);

  // Analyzed later by the leader, which only reads.
  await item.click();
  await view.getByTestId('team-request-analyze-saved').click();
  const plan = view.getByTestId('team-plan');
  await expect(plan).toContainText('The leader recommends 2 agents for 2 tasks', {
    timeout: 20_000,
  });
  await expect(item).toContainText('Plan ready');
  await expect(plan).toContainText('A path outside the project was removed');
  const args = readFileSync(fake.args, 'utf8').split('\n');
  expect(args).toEqual(expect.arrayContaining(['-p', '--restricted', 'Read,Grep,Glob', 'dontAsk']));
  const prompt = readFileSync(fake.stdin, 'utf8');
  expect(prompt).toContain('team leader of an ATLAS AI team for the project "shop"');
  expect(prompt).not.toContain('ghp_secretvalue123');

  // Each agent gets an AI instance; the team starts once.
  const agents = plan.getByTestId('team-plan-agent');
  await expect(agents).toHaveCount(2);
  await expect(agents.nth(0)).toContainText('Backend Engineer');
  await expect(agents.nth(1).getByTestId('team-plan-instance')).toContainText('Claude Code');
  await plan.getByTestId('team-plan-run').click();
  await expect(view.getByTestId('team-request-status')).not.toHaveText('Plan ready', {
    timeout: 20_000,
  });
  await expect(view.getByRole('button', { name: 'Open task' })).toBeVisible();
  await view.getByRole('button', { name: 'Open task' }).click();
  await expect(page.getByText('Notification preferences').first()).toBeVisible();
});

test('runs a team in its own worktree, then merges and removes it (PLAN-067)', async ({
  atlas,
}) => {
  const dir = atlas.workspace('shop');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ana', '-c', 'user.email=ana@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  git(dir, 'init', '-q', '-b', 'main');
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src', 'prefs.ts'), 'export {};\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'chore: base');
  atlas.cli('project', 'add', dir);
  fakeClaude(atlas.binDir, atlas.root);
  const { page } = await atlas.launch();

  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'AI Team' })
    .click();
  const view = page.getByTestId('team-view');
  await view.getByTestId('team-new-request').click();
  const form = view.getByTestId('team-request-form');
  await form.getByLabel('Title').fill('Preferences');
  await form.getByLabel('What do you need?').fill('Store a preference.');
  await form.getByTestId('team-request-analyze').click();
  const plan = view.getByTestId('team-plan');
  await expect(plan).toContainText('The leader recommends 2 agents', { timeout: 20_000 });

  // Isolated by default in a Git project, from the current branch.
  const isolation = plan.getByTestId('team-plan-worktree');
  await expect(
    isolation.getByRole('checkbox', { name: 'Work in an isolated worktree' }),
  ).toBeChecked();
  await plan.getByTestId('team-plan-run').click();
  await expect(view.getByTestId('team-request-status')).not.toHaveText('Plan ready', {
    timeout: 20_000,
  });
  const card = view.getByTestId('worktree-card');
  await expect(card).toContainText('atlas/team/preferences-');
  const treePath = (await card.locator('p').first().textContent())!.trim();
  expect(treePath).toContain(path.join(path.dirname(dir), 'shop.worktrees'));
  expect(existsSync(path.join(treePath, 'src', 'prefs.ts'))).toBe(true);

  // Work committed in the worktree is merged into main from its card.
  writeFileSync(path.join(treePath, 'src', 'prefs.ts'), 'export const prefs = true;\n');
  git(treePath, 'commit', '-qam', 'feat: store prefs');
  await view.getByTestId('team-worktrees').click();
  const listed = view.getByTestId('worktree-card').first();
  await expect(listed.getByTestId('worktree-state')).toContainText('1 commit to merge', {
    timeout: 20_000,
  });
  await expect(listed.getByTestId('worktree-merge')).toBeEnabled({ timeout: 20_000 });
  await listed.getByTestId('worktree-merge').click();
  await expect(listed).toContainText('Merged', { timeout: 20_000 });
  expect(readFileSync(path.join(dir, 'src', 'prefs.ts'), 'utf8')).toContain('prefs = true');
});

test('lists the requests of every project by phase and creates one in the chosen project (PLAN-071)', async ({
  atlas,
}) => {
  for (const name of ['shop', 'blog']) atlas.cli('project', 'add', atlas.workspace(name));
  const fake = fakeClaude(atlas.binDir, atlas.root);
  const { page } = await atlas.launch();

  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'AI Team' })
    .click();
  const view = page.getByTestId('team-view');
  const groups = view.getByTestId('team-project-group');
  const group = (name: string) =>
    groups.filter({ has: page.getByRole('heading', { name, exact: true }) });
  const item = (title: string) => view.getByTestId('team-request-item').filter({ hasText: title });
  const newRequest = async (project: string, title: string) => {
    await view.getByTestId('team-new-request').click();
    const form = view.getByTestId('team-request-form');
    await form.getByTestId('team-request-project').click();
    await page.getByRole('option', { name: project, exact: true }).click();
    await expect(form.getByTestId('team-request-project')).toHaveText(project);
    await form.getByLabel('Title').fill(title);
    await form.getByLabel('What do you need?').fill(`${title} for ${project}.`);
    return form;
  };

  // Both projects are listed at once, before any request.
  await expect(groups).toHaveCount(2);
  await expect(group('shop')).toBeVisible();
  await expect(group('blog')).toBeVisible();

  // blog: a draft saved for later, still in planning; no AI runs.
  await (await newRequest('blog', 'Later idea')).getByTestId('team-request-save').click();
  await expect(item('Later idea').getByTestId('team-request-phase')).toHaveText('Planning');
  await expect(item('Later idea')).toContainText('Draft');
  expect(existsSync(fake.stdin)).toBe(false);

  // blog: analyzed for blog, not for shop, and still in planning with its plan ready. The
  // prompt is read now: the agents started below run the fake CLI again and replace it.
  await (await newRequest('blog', 'Blog drafts')).getByTestId('team-request-analyze').click();
  const plan = view.getByTestId('team-plan');
  await expect(plan).toContainText('The leader recommends 2 agents', { timeout: 20_000 });
  await expect(item('Blog drafts')).toContainText('Plan ready');
  await expect(item('Blog drafts').getByTestId('team-request-phase')).toHaveText('Planning');
  const prompt = readFileSync(fake.stdin, 'utf8');
  expect(prompt).toContain('team leader of an ATLAS AI team for the project "blog"');
  expect(prompt).not.toContain('for the project "shop"');

  // shop: analyzed and run, so its work has started.
  await (await newRequest('shop', 'Checkout')).getByTestId('team-request-analyze').click();
  await expect(item('Checkout')).toContainText('Plan ready', { timeout: 20_000 });
  await plan.getByTestId('team-plan-run').click();
  await expect(view.getByTestId('team-request-status')).not.toHaveText('Plan ready', {
    timeout: 20_000,
  });
  await expect(item('Checkout').getByTestId('team-request-phase')).toHaveText('Started');

  // Grouped: each request is listed under its own project, both visible at once.
  await expect(group('shop').getByTestId('team-request-item')).toHaveText([/Checkout/]);
  await expect(group('blog').getByTestId('team-request-item')).toHaveText([
    /Blog drafts/,
    /Later idea/,
  ]);

  // The filter shows the requests in planning, the running ones, then all again.
  const filter = view.getByTestId('team-request-filter');
  await filter.getByRole('button', { name: 'Planning' }).click();
  await expect(filter.getByRole('button', { name: 'Planning' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(groups).toHaveCount(1);
  await expect(view.getByTestId('team-request-item')).toHaveText([/Blog drafts/, /Later idea/]);

  await filter.getByRole('button', { name: 'Running' }).click();
  await expect(groups).toHaveCount(1);
  await expect(group('shop')).toBeVisible();
  await expect(view.getByTestId('team-request-item')).toHaveText([/Checkout/]);

  await filter.getByRole('button', { name: 'All' }).click();
  await expect(groups).toHaveCount(2);
  await expect(view.getByTestId('team-request-item')).toHaveCount(3);
});
