import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../../../tests/support/temp.js';
import { createEngine, type Engine } from '../src/index.js';
import { worktreeSlug } from '../src/worktrees.js';

const gitAvailable = (() => {
  try {
    execFileSync('git', ['--version']);
    return true;
  } catch {
    return false;
  }
})();

describe('worktree names (PLAN-067)', () => {
  it('makes safe folder and branch names', () => {
    expect(worktreeSlug('Notificações por Projeto!')).toBe('notificacoes-por-projeto');
    expect(worktreeSlug('../../etc')).toBe('etc');
    expect(worktreeSlug('***')).toBe('team');
    expect(worktreeSlug('a'.repeat(60))).toHaveLength(40);
  });
});

describe.skipIf(!gitAvailable)('Engine worktrees (PLAN-067)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let engine: Engine;
  let projectId: string;
  let repo: string;
  let env: Record<string, string>;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

  beforeEach(async () => {
    temp = createTempDir();
    const home = path.join(temp.dir, 'home');
    mkdirSync(home);
    writeFileSync(
      path.join(home, '.gitconfig'),
      '[user]\n\tname = Ana Dev\n\temail = ana@example.com\n[init]\n\tdefaultBranch = main\n',
    );
    env = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
    repo = path.join(realpathSync(temp.dir), 'app');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-qm', 'chore: base');
    engine = createEngine({ dataDir: path.join(temp.dir, 'data'), env, component: 'test' });
    projectId = (await engine.createProject({ name: 'app', workspacePath: repo })).id;
  });
  afterEach(async () => {
    await engine.shutdown();
    temp.cleanup();
  });

  it('creates a sibling worktree, authorizes only it, merges and removes it safely', async () => {
    const worktree = await engine.worktrees.create({ projectId, name: 'Prefs per project' });
    expect(worktree.path).toBe(
      path.join(
        path.dirname(repo),
        'app.worktrees',
        `prefs-per-project-${worktree.id.slice(0, 6)}`,
      ),
    );
    expect(worktree).toMatchObject({ baseBranch: 'main', status: 'ACTIVE' });
    expect(worktree.branch).toMatch(/^atlas\/team\/prefs-per-project-/);

    // Terminals of the project may open in it, never in another folder.
    expect(await engine.worktrees.resolveDirectory(projectId, worktree.path)).toBe(worktree.path);
    await expect(engine.worktrees.resolveDirectory(projectId, repo)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(await engine.worktrees.workingDirectory(worktree.id, projectId)).toBe(worktree.path);
    // The Git view accepts the worktree as a repository of the project.
    expect(await engine.worktrees.projectOfRoot(worktree.path)).toBe(projectId);
    const { createEngineDispatcher } = await import('../src/rpc/dispatcher.js');
    const dispatcher = createEngineDispatcher(engine);
    await expect(
      dispatcher.call('git.workingTree', [worktree.path], 'desktop'),
    ).resolves.toMatchObject({ branch: worktree.branch });

    const [view] = await engine.worktrees.list({ projectId });
    expect(view).toMatchObject({ present: true, ahead: 0, changedFiles: 0, teamActive: false });

    await expect(engine.worktrees.merge({ worktreeId: worktree.id })).rejects.toMatchObject({
      message: 'main already has every commit of this branch.',
    });
    writeFileSync(path.join(worktree.path, 'b.txt'), 'b\n');
    git(worktree.path, 'add', 'b.txt');
    // Staged but not committed: refused.
    await expect(engine.worktrees.merge({ worktreeId: worktree.id })).rejects.toMatchObject({
      message: 'Commit the changes in the worktree before merging.',
    });
    git(worktree.path, 'commit', '-qm', 'feat: b');

    // The project folder must be on the base branch.
    git(repo, 'switch', '-qc', 'other');
    await expect(engine.worktrees.merge({ worktreeId: worktree.id })).rejects.toMatchObject({
      message: expect.stringContaining('Switch the project folder to main'),
    });
    git(repo, 'switch', '-q', 'main');
    const merged = await engine.worktrees.merge({ worktreeId: worktree.id });
    expect(merged.operation.status).toBe('succeeded');
    expect(merged.worktree).toMatchObject({ status: 'ACTIVE', ahead: 0 });
    expect(merged.worktree.mergedAt).not.toBeNull();
    expect(existsSync(path.join(repo, 'b.txt'))).toBe(true);

    // Uncommitted work is never discarded without confirmation.
    writeFileSync(path.join(worktree.path, 'draft.txt'), 'wip\n');
    await expect(engine.worktrees.remove({ worktreeId: worktree.id })).rejects.toMatchObject({
      message: 'Uncommitted changes would be lost.',
    });
    expect(existsSync(path.join(worktree.path, 'draft.txt'))).toBe(true);
    const removed = await engine.worktrees.remove({
      worktreeId: worktree.id,
      discardChanges: true,
    });
    expect(removed).toMatchObject({ branchDeleted: true, note: null });
    expect(removed.worktree.status).toBe('REMOVED');
    expect(existsSync(worktree.path)).toBe(false);
    expect(git(repo, 'branch', '--list', worktree.branch)).toBe('');
    expect(await engine.worktrees.list({ projectId })).toEqual([]);
    await expect(engine.worktrees.resolveDirectory(projectId, repo)).rejects.toBeTruthy();
  });

  it('keeps an unmerged branch, forgets folders deleted outside ATLAS and refuses the CLI', async () => {
    const worktree = await engine.worktrees.create({ projectId, name: 'wip' });
    writeFileSync(path.join(worktree.path, 'c.txt'), 'c\n');
    git(worktree.path, 'add', 'c.txt');
    git(worktree.path, 'commit', '-qm', 'feat: c');
    const kept = await engine.worktrees.remove({ worktreeId: worktree.id });
    expect(kept.branchDeleted).toBe(false);
    expect(kept.note).toContain('was kept');
    expect(git(repo, 'branch', '--list', worktree.branch)).toContain(worktree.branch);

    const gone = await engine.worktrees.create({ projectId, name: 'gone' });
    execFileSync('rm', ['-rf', gone.path]);
    const [view] = await engine.worktrees.list({ projectId });
    expect(view).toMatchObject({ id: gone.id, present: false });
    expect((await engine.worktrees.remove({ worktreeId: gone.id })).worktree.status).toBe(
      'REMOVED',
    );

    const { createEngineDispatcher } = await import('../src/rpc/dispatcher.js');
    await expect(
      createEngineDispatcher(engine).call('worktrees.list', [{ projectId }], 'cli'),
    ).rejects.toBeTruthy();
  });
});
