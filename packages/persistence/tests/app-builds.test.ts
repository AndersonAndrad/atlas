import path from 'node:path';
import type { AppBuild } from '@atlas/contracts';
import {
  MIGRATIONS,
  SqliteAppBuildRepository,
  getSchemaVersion,
  openDatabase,
  type Database,
} from '@atlas/persistence';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../../../tests/support/temp.js';

const PROJECT = '00000000-0000-4000-8000-0000000000a1';
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;

const build = (n: number, overrides: Partial<AppBuild> = {}): AppBuild => ({
  id: id(n),
  projectId: PROJECT,
  appDir: 'apps/mobile',
  platform: 'ANDROID',
  profile: 'preview',
  status: 'IN_PROGRESS',
  appVersion: '1.0.0',
  appBuildVersion: String(n),
  distribution: null,
  gitCommitHash: null,
  gitCommitMessage: null,
  createdAt: `2026-11-28T10:00:0${n}.000Z`,
  completedAt: null,
  artifactUrl: null,
  pageUrl: null,
  errorMessage: null,
  validation: null,
  checkedAt: 'x',
  ...overrides,
});

describe('app builds in SQLite (migration v28)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let db: Database;
  let store: SqliteAppBuildRepository;

  beforeEach(() => {
    temp = createTempDir();
    db = openDatabase({ filePath: path.join(temp.dir, 'atlas.db') });
    store = new SqliteAppBuildRepository(db);
    db.prepare(
      `INSERT INTO projects (id, name, workspace_path, path_key, tags, is_git_repository,
         created_at, updated_at) VALUES (?, 'app', '/app', '/app', '[]', 1, 'x', 'x')`,
    ).run(PROJECT);
  });
  afterEach(() => {
    db.close();
    temp.cleanup();
  });

  it('migrates a v27 database', () => {
    db.close();
    const file = path.join(temp.dir, 'v27.db');
    db = openDatabase({ filePath: file, migrations: MIGRATIONS.slice(0, 27) });
    expect(getSchemaVersion(db)).toBe(27);
    db.close();
    db = openDatabase({ filePath: file });
    expect(getSchemaVersion(db)).toBe(28);
  });

  it('keeps the validation when EAS reports a build again, and lists active ones', async () => {
    await store.save(build(1));
    await store.save(build(2, { status: 'FINISHED' }));
    const validation = {
      installed: true,
      tested: true,
      versionChecked: true,
      note: 'Pixel 8',
      updatedBy: 'ana',
      updatedAt: 'y',
    };
    await store.setValidation(id(2), validation);
    await store.save(build(2, { status: 'FINISHED', artifactUrl: 'https://expo.dev/a.apk' }));
    expect(await store.get(id(2))).toMatchObject({
      validation,
      artifactUrl: 'https://expo.dev/a.apk',
    });
    expect((await store.listActive()).map((item) => item.id)).toEqual([id(1)]);
    expect((await store.listForApp(PROJECT, 'apps/mobile', 10)).map((item) => item.id)).toEqual([
      id(2),
      id(1),
    ]);
    db.prepare('DELETE FROM projects WHERE id = ?').run(PROJECT);
    expect(await store.get(id(1))).toBeNull();
  });
});
