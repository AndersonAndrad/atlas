import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitOperationCoordinator, GitWorkspaceService, parseWorktreeList } from '@atlas/git';
import { createTempDir } from '../../../tests/support/temp.js';
import { createGitExecutor } from '../src/index.js';

const gitAvailable = (() => {
  try {
    execFileSync('git', ['--version']);
    return true;
  } catch {
    return false;
  }
})();

describe('git worktree list parsing (PLAN-067)', () => {
  it('reads paths, branches, detached and prunable worktrees', () => {
    const text = [
      'worktree /work/app',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/main',
      '',
      'worktree /work/app.worktrees/team',
      'HEAD 2222222222222222222222222222222222222222',
      'branch refs/heads/atlas/team/prefs-1a2b',
      '',
      'worktree /work/gone',
      'HEAD 3333333333333333333333333333333333333333',
      'detached',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\n');
    expect(parseWorktreeList(text)).toEqual([
      { path: '/work/app', head: '1'.repeat(40), branch: 'main', bare: false, prunable: false },
      {
        path: '/work/app.worktrees/team',
        head: '2'.repeat(40),
        branch: 'atlas/team/prefs-1a2b',
        bare: false,
        prunable: false,
      },
      { path: '/work/gone', head: '3'.repeat(40), branch: null, bare: false, prunable: true },
    ]);
  });
});

describe.skipIf(!gitAvailable)('Git worktrees (PLAN-067)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let env: Record<string, string>;
  let service: GitWorkspaceService;
  let dir: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      env: { ...env, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
    }).trim();

  beforeEach(() => {
    temp = createTempDir();
    const home = path.join(temp.dir, 'home');
    mkdirSync(home);
    env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, XDG_CONFIG_HOME: home };
    writeFileSync(
      path.join(home, '.gitconfig'),
      '[user]\n\tname = Ana Dev\n\temail = ana@example.com\n[init]\n\tdefaultBranch = main\n',
    );
    service = new GitWorkspaceService({
      exec: createGitExecutor({ env }),
      coordinator: new GitOperationCoordinator({ generateId: randomUUID }),
    });
    dir = realpathSync(path.join(temp.dir)) + '/repo';
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-qm', 'chore: base');
  });
  afterEach(() => temp.cleanup());

  it('creates a worktree on a new branch, counts its commits, merges and removes it', async () => {
    const tree = path.join(path.dirname(dir), 'repo.worktrees', 'prefs');
    const added = await service.addWorktree(dir, {
      path: tree,
      branch: 'atlas/team/prefs-1',
      base: 'main',
    });
    expect(added).toMatchObject({ status: 'succeeded', kind: 'add-worktree' });
    expect(existsSync(path.join(tree, 'a.txt'))).toBe(true);
    const listed = await service.worktrees(dir);
    expect(listed.map((entry) => entry.branch)).toEqual(['main', 'atlas/team/prefs-1']);

    writeFileSync(path.join(tree, 'b.txt'), 'b\n');
    git(tree, 'add', 'b.txt');
    git(tree, 'commit', '-qm', 'feat: b');
    expect(await service.commitsAhead(dir, 'main', 'atlas/team/prefs-1')).toBe(1);
    expect(await service.commitsAhead(dir, 'main', 'missing')).toBeNull();

    // Not merged yet: the branch is kept.
    expect(await service.deleteMergedBranch(dir, 'atlas/team/prefs-1', 'main')).toBe(false);
    expect((await service.merge(dir, 'atlas/team/prefs-1')).status).toBe('succeeded');
    expect(existsSync(path.join(dir, 'b.txt'))).toBe(true);

    expect(
      await service.removeWorktree(dir, { path: listed[1]!.path, force: false }),
    ).toMatchObject({ status: 'succeeded' });
    expect(existsSync(tree)).toBe(false);
    expect(await service.deleteMergedBranch(dir, 'atlas/team/prefs-1', 'main')).toBe(true);
    expect(git(dir, 'branch', '--list', 'atlas/team/prefs-1')).toBe('');
  });

  it('keeps uncommitted work unless forced, and refuses invalid input', async () => {
    const tree = path.join(path.dirname(dir), 'repo.worktrees', 'wip');
    await service.addWorktree(dir, { path: tree, branch: 'atlas/team/wip', base: 'main' });
    writeFileSync(path.join(tree, 'draft.txt'), 'unsaved\n');
    const entry = (await service.worktrees(dir))[1]!;
    const refused = await service.removeWorktree(dir, { path: entry.path, force: false });
    expect(refused.status).toBe('failed');
    expect(existsSync(path.join(tree, 'draft.txt'))).toBe(true);

    await expect(
      service.removeWorktree(dir, { path: (await service.worktrees(dir))[0]!.path, force: true }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.addWorktree(dir, { path: `${tree}-2`, branch: 'atlas/team/wip', base: 'main' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.addWorktree(dir, { path: `${tree}-3`, branch: 'bad..name', base: 'main' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.addWorktree(dir, { path: `${tree}-4`, branch: 'atlas/team/x', base: 'nope' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    expect(await service.removeWorktree(dir, { path: entry.path, force: true })).toMatchObject({
      status: 'succeeded',
    });
    expect(existsSync(tree)).toBe(false);
  });
});
