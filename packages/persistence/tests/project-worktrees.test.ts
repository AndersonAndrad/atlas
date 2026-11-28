import path from 'node:path';
import type { ProjectWorktree } from '@atlas/contracts';
import {
  MIGRATIONS,
  SqliteProjectWorktreeRepository,
  getSchemaVersion,
  openDatabase,
  type Database,
} from '@atlas/persistence';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../../../tests/support/temp.js';

const PROJECT = '00000000-0000-4000-8000-0000000000a1';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const worktree = (n: number, overrides: Partial<ProjectWorktree> = {}): ProjectWorktree => ({
  id: id(n),
  projectId: PROJECT,
  path: `/work/api.worktrees/team-${n}`,
  branch: `atlas/team/team-${n}`,
  baseBranch: 'main',
  teamRequestId: null,
  status: 'ACTIVE',
  createdAt: `2026-11-28T10:00:0${n}.000Z`,
  updatedAt: `2026-11-28T10:00:0${n}.000Z`,
  mergedAt: null,
  removedAt: null,
  ...overrides,
});

describe('project worktrees in SQLite (migration v27)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let db: Database;
  let store: SqliteProjectWorktreeRepository;

  beforeEach(() => {
    temp = createTempDir();
    db = openDatabase({ filePath: path.join(temp.dir, 'atlas.db') });
    store = new SqliteProjectWorktreeRepository(db);
    db.prepare(
      `INSERT INTO projects (id, name, workspace_path, path_key, tags, is_git_repository,
         created_at, updated_at) VALUES (?, 'api', '/work/api', '/work/api', '[]', 1, 'x', 'x')`,
    ).run(PROJECT);
  });

  afterEach(() => {
    db.close();
    temp.cleanup();
  });

  it('migrates a v26 database', () => {
    db.close();
    const file = path.join(temp.dir, 'v26.db');
    db = openDatabase({ filePath: file, migrations: MIGRATIONS.slice(0, 26) });
    expect(getSchemaVersion(db)).toBe(26);
    db.close();
    db = openDatabase({ filePath: file });
    expect(getSchemaVersion(db)).toBe(27);
    expect(db.prepare('SELECT COUNT(*) AS n FROM project_worktrees').get()).toEqual({ n: 0 });
  });

  it('stores worktrees, keeps one open per path and keeps removed ones as history', async () => {
    await store.insert(worktree(1));
    await store.insert(worktree(2, { teamRequestId: id(9) }));
    expect((await store.listForProject(PROJECT)).map((item) => item.id)).toEqual([id(2), id(1)]);
    await expect(store.insert(worktree(3, { path: worktree(1).path }))).rejects.toMatchObject({
      code: 'PROJECT_PERSISTENCE_ERROR',
    });
    const removed = {
      ...worktree(1),
      status: 'REMOVED' as const,
      removedAt: '2026-11-28T11:00:00.000Z',
      updatedAt: '2026-11-28T11:00:00.000Z',
    };
    await store.update(removed);
    expect(await store.get(id(1))).toEqual(removed);
    expect((await store.listOpen()).map((item) => item.id)).toEqual([id(2)]);
    // The path is free again once removed.
    await store.insert(worktree(3, { path: worktree(1).path }));
  });

  it('removes worktrees with their project', async () => {
    await store.insert(worktree(1));
    db.prepare('DELETE FROM projects WHERE id = ?').run(PROJECT);
    expect(await store.get(id(1))).toBeNull();
  });
});
