import type { ProjectWorktree } from '@atlas/contracts';
import { AtlasError } from '@atlas/shared';
import type { Database } from './database.js';

interface Row {
  id: string;
  project_id: string;
  path: string;
  branch: string;
  base_branch: string;
  team_request_id: string | null;
  status: ProjectWorktree['status'];
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  removed_at: string | null;
}

const toWorktree = (row: Row): ProjectWorktree => ({
  id: row.id,
  projectId: row.project_id,
  path: row.path,
  branch: row.branch,
  baseBranch: row.base_branch,
  teamRequestId: row.team_request_id,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  mergedAt: row.merged_at,
  removedAt: row.removed_at,
});

/** Storage of the worktrees ATLAS created (migration v27, PLAN-067). */
export interface ProjectWorktreeStore {
  /** Newest first, removed ones included. */
  listForProject(projectId: string): Promise<ProjectWorktree[]>;
  /** Not removed, every project. */
  listOpen(): Promise<ProjectWorktree[]>;
  get(id: string): Promise<ProjectWorktree | null>;
  insert(worktree: ProjectWorktree): Promise<void>;
  update(worktree: ProjectWorktree): Promise<void>;
}

export class SqliteProjectWorktreeRepository implements ProjectWorktreeStore {
  constructor(private readonly db: Database) {}

  private run<T>(operation: string, action: () => T): T {
    try {
      return action();
    } catch (error) {
      if (error instanceof AtlasError) throw error;
      throw new AtlasError('PROJECT_PERSISTENCE_ERROR', 'Worktree could not be saved.', {
        cause: error,
        details: { operation },
      });
    }
  }

  private select(where: string, ...params: string[]): ProjectWorktree[] {
    return (
      this.db
        .prepare(`SELECT * FROM project_worktrees WHERE ${where}`)
        .all(...params) as unknown as Row[]
    ).map(toWorktree);
  }

  async listForProject(projectId: string): Promise<ProjectWorktree[]> {
    return this.run('list', () =>
      this.select('project_id = ? ORDER BY created_at DESC, rowid DESC', projectId),
    );
  }

  async listOpen(): Promise<ProjectWorktree[]> {
    return this.run('listOpen', () => this.select(`status <> 'REMOVED' ORDER BY created_at`));
  }

  async get(id: string): Promise<ProjectWorktree | null> {
    return this.run('get', () => this.select('id = ?', id)[0] ?? null);
  }

  async insert(worktree: ProjectWorktree): Promise<void> {
    this.run('insert', () => {
      this.db
        .prepare(
          `INSERT INTO project_worktrees (id, project_id, path, branch, base_branch,
             team_request_id, status, created_at, updated_at, merged_at, removed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          worktree.id,
          worktree.projectId,
          worktree.path,
          worktree.branch,
          worktree.baseBranch,
          worktree.teamRequestId,
          worktree.status,
          worktree.createdAt,
          worktree.updatedAt,
          worktree.mergedAt,
          worktree.removedAt,
        );
    });
  }

  async update(worktree: ProjectWorktree): Promise<void> {
    this.run('update', () => {
      this.db
        .prepare(
          `UPDATE project_worktrees SET status = ?, updated_at = ?, merged_at = ?, removed_at = ?
           WHERE id = ?`,
        )
        .run(
          worktree.status,
          worktree.updatedAt,
          worktree.mergedAt,
          worktree.removedAt,
          worktree.id,
        );
    });
  }
}
