import path from 'node:path';
import type { StoredTeamRequest } from '@atlas/context';
import {
  MIGRATIONS,
  SqliteTeamRequestRepository,
  getSchemaVersion,
  openDatabase,
  type Database,
} from '@atlas/persistence';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../../../tests/support/temp.js';

const PROJECT = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';

const request = (id: string, overrides: Partial<StoredTeamRequest> = {}): StoredTeamRequest => ({
  id,
  projectId: PROJECT,
  title: 'Prefs',
  context: 'Do it',
  leader: { provider: 'claude', profileId: null },
  status: 'DRAFT',
  plan: null,
  answers: null,
  jobId: null,
  failure: null,
  taskId: null,
  teamExecutionId: null,
  worktreeId: null,
  preparation: null,
  createdAt: '2026-11-28T10:00:00.000Z',
  updatedAt: '2026-11-28T10:00:00.000Z',
  analyzedAt: null,
  ...overrides,
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('AI Team requests in SQLite (migration v26)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let db: Database;
  let store: SqliteTeamRequestRepository;

  beforeEach(() => {
    temp = createTempDir();
    db = openDatabase({ filePath: path.join(temp.dir, 'atlas.db') });
    store = new SqliteTeamRequestRepository(db);
    for (const [project, folder] of [
      [PROJECT, '/api'],
      [OTHER, '/web'],
    ]) {
      db.prepare(
        `INSERT INTO projects (id, name, workspace_path, path_key, tags, is_git_repository,
           created_at, updated_at) VALUES (?, 'p', ?, ?, '[]', 1, 'x', 'x')`,
      ).run(project!, folder!, folder!);
    }
  });

  afterEach(() => {
    db.close();
    temp.cleanup();
  });

  it('migrates a v25 database without touching existing data', () => {
    db.close();
    const file = path.join(temp.dir, 'v25.db');
    db = openDatabase({ filePath: file, migrations: MIGRATIONS.slice(0, 25) });
    expect(getSchemaVersion(db)).toBe(25);
    db.close();
    db = openDatabase({ filePath: file });
    expect(getSchemaVersion(db)).toBe(28);
    expect(db.prepare('SELECT COUNT(*) AS n FROM team_requests').get()).toEqual({ n: 0 });
  });

  it('stores, updates and lists requests per project, newest first', async () => {
    await store.insert(request(id(1)));
    await store.insert(request(id(2), { createdAt: '2026-11-28T11:00:00.000Z' }));
    await store.insert(request(id(3), { projectId: OTHER }));
    expect((await store.listForProject(PROJECT)).map((item) => item.id)).toEqual([id(2), id(1)]);
    const planned = request(id(1), {
      status: 'ANALYZING',
      jobId: 'job-1',
      answers: 'yes',
      updatedAt: '2026-11-28T12:00:00.000Z',
    });
    await store.update(planned);
    expect(await store.get(id(1))).toEqual(planned);
    expect((await store.listAnalyzing()).map((item) => item.id)).toEqual([id(1)]);
    await expect(store.update(request(id(9)))).rejects.toMatchObject({
      code: 'TEAM_REQUEST_NOT_FOUND',
    });
    // Only the job id: a plan written meanwhile by the job stays.
    await store.update(request(id(2), { status: 'PLANNED', answers: 'kept' }));
    await store.setJob(id(2), 'job-2');
    expect(await store.get(id(2))).toMatchObject({
      status: 'PLANNED',
      answers: 'kept',
      jobId: 'job-2',
    });
    await store.remove(id(2));
    expect(await store.get(id(2))).toBeNull();
  });

  it("keeps each agent's wave in a stored plan and reads plans stored without waves (SDD-028)", async () => {
    const agent = (key: string, wave?: number | null) => ({
      key,
      role: 'backend' as const,
      reason: 'r',
      brief: 'b',
      tasks: [],
      ...(wave === undefined ? {} : { wave }),
    });
    const plan = (agents: ReturnType<typeof agent>[]) => ({
      summary: 's',
      agents,
      risks: [],
      questions: [],
      warnings: [],
    });
    const waved = request(id(1), {
      status: 'PLANNED',
      plan: plan([agent('agent-1', 1), agent('agent-2', 1), agent('agent-3', null)]),
    });
    const legacy = request(id(2), { status: 'PLANNED', plan: plan([agent('agent-1')]) });
    await store.insert(waved);
    await store.insert(legacy);
    expect((await store.get(id(1)))?.plan?.agents.map((item) => item.wave)).toEqual([1, 1, null]);
    const read = await store.get(id(2));
    expect(read).toEqual(legacy);
    expect(read?.plan?.agents[0]).not.toHaveProperty('wave');
  });

  it('removes requests with their project and refuses unknown statuses', async () => {
    await store.insert(request(id(1)));
    db.prepare('DELETE FROM projects WHERE id = ?').run(PROJECT);
    expect(await store.get(id(1))).toBeNull();
    await expect(
      store.insert(request(id(2), { projectId: OTHER, status: 'DONE' as never })),
    ).rejects.toMatchObject({ code: 'PROJECT_PERSISTENCE_ERROR' });
  });
});
