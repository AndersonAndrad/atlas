import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitOperationCoordinator, GitWorkspaceService } from '@atlas/git';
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

describe.skipIf(!gitAvailable)('Commit --amend --no-edit (PLAN-068)', () => {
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
  const amend = async (paths: string[], extra: Record<string, unknown> = {}) =>
    service.commit({
      repositoryRoot: dir,
      message: '',
      stage: paths,
      unstage: [],
      expectedFingerprint: (await service.workingTree(dir)).indexFingerprint,
      push: false,
      amend: true,
      ...extra,
    });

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
    dir = path.join(temp.dir, 'repo');
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
  });
  afterEach(() => temp.cleanup());

  it('refuses without a commit to amend', async () => {
    writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    await expect(amend(['a.txt'])).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await service.lastCommit(dir)).toBeNull();
  });

  it('adds the selection to the last commit and keeps its message', async () => {
    writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-qm', 'feat: add a');
    writeFileSync(path.join(dir, 'b.txt'), 'b\n');
    const result = await amend(['b.txt']);
    expect(result.commit.status).toBe('succeeded');
    expect(result.commit.summary).toMatch(/^Amended [0-9a-f]{7} on main: feat: add a/);
    expect(git(dir, 'log', '--format=%s')).toBe('feat: add a');
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([
      'a.txt',
      'b.txt',
    ]);
    expect(await service.lastCommit(dir)).toEqual({ subject: 'feat: add a', pushed: false });
  });

  it('asks before amending a pushed commit and never pushes it', async () => {
    const remote = path.join(temp.dir, 'remote.git');
    git(temp.dir, 'init', '-q', '--bare', remote);
    writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-qm', 'feat: add a');
    git(dir, 'remote', 'add', 'origin', remote);
    git(dir, 'push', '-q', '-u', 'origin', 'main');
    expect(await service.lastCommit(dir)).toEqual({ subject: 'feat: add a', pushed: true });

    writeFileSync(path.join(dir, 'b.txt'), 'b\n');
    await expect(amend(['b.txt'])).rejects.toMatchObject({
      issues: [expect.objectContaining({ field: 'confirmAmendPushed' })],
    });
    await expect(amend(['b.txt'], { push: true, confirmAmendPushed: true })).rejects.toMatchObject({
      issues: [expect.objectContaining({ field: 'push' })],
    });
    const result = await amend(['b.txt'], { confirmAmendPushed: true });
    expect(result.commit.status).toBe('succeeded');
    expect(await service.lastCommit(dir)).toEqual({ subject: 'feat: add a', pushed: false });
  });

  it('still requires a message for a normal commit', async () => {
    writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    const { GitCommitInputSchema } = await import('@atlas/contracts');
    expect(
      GitCommitInputSchema.safeParse({
        repositoryRoot: dir,
        message: '',
        stage: ['a.txt'],
        unstage: [],
        expectedFingerprint: 'a'.repeat(64),
        push: false,
      }).success,
    ).toBe(false);
  });
});
