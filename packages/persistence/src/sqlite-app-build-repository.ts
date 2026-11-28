import type { AppBuild } from '@atlas/contracts';
import { AtlasError } from '@atlas/shared';
import type { Database } from './database.js';

interface Row {
  id: string;
  project_id: string;
  app_dir: string;
  status: AppBuild['status'];
  created_at: string;
  data: string;
}

type Data = Omit<AppBuild, 'id' | 'projectId' | 'appDir' | 'status' | 'createdAt'>;

const toBuild = (row: Row): AppBuild => ({
  ...(JSON.parse(row.data) as Data),
  id: row.id,
  projectId: row.project_id,
  appDir: row.app_dir,
  status: row.status,
  createdAt: row.created_at,
});

const dataOf = (build: AppBuild): string => {
  const {
    id: _id,
    projectId: _projectId,
    appDir: _appDir,
    status: _status,
    createdAt: _createdAt,
    ...data
  } = build;
  return JSON.stringify(data satisfies Data);
};

/** Storage of the EAS builds ATLAS read (PLAN-069). */
export interface AppBuildStore {
  /** Newest first. */
  listForApp(projectId: string, appDir: string, limit: number): Promise<AppBuild[]>;
  /** Builds still running on EAS, oldest first. */
  listActive(): Promise<AppBuild[]>;
  get(id: string): Promise<AppBuild | null>;
  /** Inserts or replaces what EAS reported; the user's validation is kept. */
  save(build: AppBuild): Promise<AppBuild>;
  setValidation(id: string, validation: AppBuild['validation']): Promise<void>;
}

export class SqliteAppBuildRepository implements AppBuildStore {
  constructor(private readonly db: Database) {}

  private run<T>(operation: string, action: () => T): T {
    try {
      return action();
    } catch (error) {
      if (error instanceof AtlasError) throw error;
      throw new AtlasError('PROJECT_PERSISTENCE_ERROR', 'App build could not be saved.', {
        cause: error,
        details: { operation },
      });
    }
  }

  private select(where: string, ...params: (string | number)[]): AppBuild[] {
    return (
      this.db.prepare(`SELECT * FROM app_builds WHERE ${where}`).all(...params) as unknown as Row[]
    ).map(toBuild);
  }

  async listForApp(projectId: string, appDir: string, limit: number): Promise<AppBuild[]> {
    return this.run('list', () =>
      this.select(
        'project_id = ? AND app_dir = ? ORDER BY created_at DESC LIMIT ?',
        projectId,
        appDir,
        limit,
      ),
    );
  }

  async listActive(): Promise<AppBuild[]> {
    return this.run('listActive', () =>
      this.select(
        `status IN ('NEW', 'IN_QUEUE', 'IN_PROGRESS', 'PENDING_CANCEL') ORDER BY created_at`,
      ),
    );
  }

  async get(id: string): Promise<AppBuild | null> {
    return this.run('get', () => this.select('id = ?', id)[0] ?? null);
  }

  async save(build: AppBuild): Promise<AppBuild> {
    return this.run('save', () => {
      const existing = this.select('id = ?', build.id)[0];
      const merged: AppBuild = { ...build, validation: existing?.validation ?? build.validation };
      this.db
        .prepare(
          `INSERT INTO app_builds (id, project_id, app_dir, status, created_at, data)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET status = excluded.status, data = excluded.data`,
        )
        .run(
          merged.id,
          merged.projectId,
          merged.appDir,
          merged.status,
          merged.createdAt,
          dataOf(merged),
        );
      return merged;
    });
  }

  async setValidation(id: string, validation: AppBuild['validation']): Promise<void> {
    this.run('setValidation', () => {
      const existing = this.select('id = ?', id)[0];
      if (existing === undefined) throw new AtlasError('VALIDATION_FAILED', 'Unknown build.');
      this.db
        .prepare('UPDATE app_builds SET data = ? WHERE id = ?')
        .run(dataOf({ ...existing, validation }), id);
    });
  }
}
