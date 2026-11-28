import type { StoredTeamRequest, TeamRequestStore } from '@atlas/context';
import { AtlasError } from '@atlas/shared';
import type { Database } from './database.js';

interface Row {
  id: string;
  project_id: string;
  status: StoredTeamRequest['status'];
  data: string;
  created_at: string;
  updated_at: string;
}

/** Everything but the columns: request text, leader, plan, answers and references. */
type Data = Omit<StoredTeamRequest, 'id' | 'projectId' | 'status' | 'createdAt' | 'updatedAt'>;

const toRequest = (row: Row): StoredTeamRequest => ({
  ...(JSON.parse(row.data) as Data),
  id: row.id,
  projectId: row.project_id,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const dataOf = (request: StoredTeamRequest): string => {
  const {
    id: _id,
    projectId: _projectId,
    status: _status,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...data
  } = request;
  return JSON.stringify(data satisfies Data);
};

/** AI Team requests (migration v26, PLAN-066). Rows are deleted with their project. */
export class SqliteTeamRequestRepository implements TeamRequestStore {
  constructor(private readonly db: Database) {}

  private run<T>(operation: string, action: () => T): T {
    try {
      return action();
    } catch (error) {
      if (error instanceof AtlasError) throw error;
      throw new AtlasError('PROJECT_PERSISTENCE_ERROR', 'Team request could not be saved.', {
        cause: error,
        details: { operation },
      });
    }
  }

  private select(where: string, ...params: string[]): StoredTeamRequest[] {
    return (
      this.db
        .prepare(`SELECT * FROM team_requests WHERE ${where}`)
        .all(...params) as unknown as Row[]
    ).map(toRequest);
  }

  async listForProject(projectId: string): Promise<StoredTeamRequest[]> {
    return this.run('list', () =>
      this.select('project_id = ? ORDER BY created_at DESC, rowid DESC', projectId),
    );
  }

  async listAnalyzing(): Promise<StoredTeamRequest[]> {
    return this.run('listAnalyzing', () => this.select(`status = 'ANALYZING' ORDER BY created_at`));
  }

  async get(id: string): Promise<StoredTeamRequest | null> {
    return this.run('get', () => this.select('id = ?', id)[0] ?? null);
  }

  async insert(request: StoredTeamRequest): Promise<void> {
    this.run('insert', () => {
      this.db
        .prepare(
          `INSERT INTO team_requests (id, project_id, status, data, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          request.id,
          request.projectId,
          request.status,
          dataOf(request),
          request.createdAt,
          request.updatedAt,
        );
    });
  }

  async update(request: StoredTeamRequest): Promise<void> {
    this.run('update', () => {
      const result = this.db
        .prepare('UPDATE team_requests SET status = ?, data = ?, updated_at = ? WHERE id = ?')
        .run(request.status, dataOf(request), request.updatedAt, request.id);
      if (result.changes === 0) throw new AtlasError('TEAM_REQUEST_NOT_FOUND');
    });
  }

  async setJob(id: string, jobId: string): Promise<void> {
    this.run('setJob', () => {
      this.db
        .prepare(`UPDATE team_requests SET data = json_set(data, '$.jobId', ?) WHERE id = ?`)
        .run(jobId, id);
    });
  }

  async remove(id: string): Promise<void> {
    this.run('remove', () => {
      this.db.prepare('DELETE FROM team_requests WHERE id = ?').run(id);
    });
  }
}
