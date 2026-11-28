import { mkdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  CreateWorktreeSchema,
  ListWorktreesSchema,
  MergeWorktreeSchema,
  OpenWorktreeTerminalSchema,
  RemoveWorktreeSchema,
  WORKTREE_BRANCH_PREFIX,
  parseInput,
  type GitOperation,
  type GitStatus,
  type ProjectWorktree,
  type ProjectWorktreeView,
  type RemovedWorktree,
  type TerminalSession,
} from '@atlas/contracts';
import type { GitWorkspaceService, GitWorktreeEntry } from '@atlas/git';
import type { ProjectWorktreeStore } from '@atlas/persistence';
import { AtlasError, describeError, type Logger } from '@atlas/shared';

/** Files listed when uncommitted changes would be lost. */
const LISTED_FILES_MAX = 20;

export interface ProjectWorktreeServiceDependencies {
  store: ProjectWorktreeStore;
  project(
    projectId: string,
  ): Promise<{ id: string; name: string; workspacePath: string; available: boolean } | null>;
  git: GitWorkspaceService;
  inspect(directory: string): Promise<GitStatus>;
  /** Running terminals, to tell which ones are inside a worktree. */
  terminals(): { currentCwd: string; status: string }[];
  openTerminal(input: { projectId: string; cwd: string; title: string }): Promise<TerminalSession>;
  /** A team works in the worktree now. */
  teamActive(worktreeId: string): Promise<boolean>;
  onChanged?: (projectId: string) => void;
  clock: { now(): Date };
  generateId: () => string;
  logger: Logger;
}

const inside = (child: string, parent: string) =>
  child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/** A folder and branch name part: lower case letters, digits and dashes. */
export function worktreeSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug === '' ? 'team' : slug;
}

function invalid(field: string, message: string): AtlasError {
  return new AtlasError('VALIDATION_FAILED', message, { issues: [{ field, message }] });
}

function failed(operation: GitOperation, fallback: string): AtlasError {
  const message = operation.error?.message ?? fallback;
  return invalid('worktreeId', message);
}

/**
 * Git worktrees of AI teams (SDD-005 FR-522, PLAN-067). Each one is a sibling folder of the
 * repository (`<repository>.worktrees/<name>`, Q1) on a new `atlas/team/…` branch from a
 * local base branch. Only worktrees registered here may host a project's terminals, jobs and
 * teams. Merging runs a plain `git merge` in the project folder, which must be on the base
 * branch and clean (Q6); removing never discards work without the user's confirmation (R3).
 */
export class ProjectWorktreeService {
  constructor(private readonly deps: ProjectWorktreeServiceDependencies) {}

  async list(input: unknown): Promise<ProjectWorktreeView[]> {
    const { projectId } = parseInput(ListWorktreesSchema, input);
    const project = await this.deps.project(projectId);
    const records = (await this.deps.store.listForProject(projectId)).filter(
      (item) => item.status !== 'REMOVED',
    );
    if (project === null || records.length === 0) return [];
    const root = await this.repositoryRoot(project.workspacePath).catch(() => null);
    const entries = root === null ? [] : await this.entries(root);
    return Promise.all(records.map((record) => this.view(record, root, entries)));
  }

  /** Creates a worktree for a team; the caller registered the project as a Git repository. */
  async create(input: unknown): Promise<ProjectWorktree> {
    const value = parseInput(CreateWorktreeSchema, input);
    const project = await this.requireProject(value.projectId);
    const root = await this.repositoryRoot(project.workspacePath);
    const base = value.baseBranch ?? (await this.deps.git.branches(root)).current;
    if (base === null || base === undefined) {
      throw invalid('baseBranch', 'Switch the project to a branch, or choose a base branch.');
    }
    const id = this.deps.generateId();
    const slug = `${worktreeSlug(value.name)}-${id.slice(0, 6)}`;
    const parent = path.join(path.dirname(root), `${path.basename(root)}.worktrees`);
    const folder = path.join(parent, slug);
    if (await stat(folder).catch(() => null)) {
      throw invalid('name', 'A folder with this name already exists. Try again.');
    }
    await mkdir(parent, { recursive: true });
    const operation = await this.deps.git.addWorktree(root, {
      path: folder,
      branch: `${WORKTREE_BRANCH_PREFIX}${slug}`,
      base,
    });
    if (operation.status !== 'succeeded') {
      throw failed(operation, 'Git could not create the worktree.');
    }
    const now = this.now();
    const worktree: ProjectWorktree = {
      id,
      projectId: project.id,
      path: await realpath(folder),
      branch: `${WORKTREE_BRANCH_PREFIX}${slug}`,
      baseBranch: base,
      teamRequestId: value.teamRequestId ?? null,
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
      mergedAt: null,
      removedAt: null,
    };
    try {
      await this.deps.store.insert(worktree);
    } catch (error) {
      // Not registered means unusable and invisible: Git forgets it again.
      await this.deps.git
        .removeWorktree(root, { path: folder, force: false })
        .catch(() => undefined);
      throw error;
    }
    this.deps.logger.info('Worktree created', {
      worktreeId: id,
      projectId: project.id,
      teamRequestId: worktree.teamRequestId,
    });
    this.changed(project.id);
    return worktree;
  }

  /** The folder a team or terminal of the project works in: the project's place in the worktree. */
  async workingDirectory(worktreeId: string, projectId: string): Promise<string> {
    const worktree = await this.requireActive(worktreeId);
    if (worktree.projectId !== projectId) {
      throw invalid('worktreeId', 'This worktree belongs to another project.');
    }
    const project = await this.requireProject(projectId);
    const root = await this.repositoryRoot(project.workspacePath);
    if (!(await this.listed(root, worktree.path))) {
      throw invalid('worktreeId', 'Git no longer lists this worktree. Remove it.');
    }
    const relative = path.relative(root, await realpath(project.workspacePath));
    return path.join(worktree.path, relative);
  }

  /**
   * The realpath of `directory` when it is inside an active worktree registered for the
   * project and Git still lists it; for terminals (PLAN-067 R7). Throws otherwise.
   */
  async resolveDirectory(projectId: string, directory: string): Promise<string> {
    const resolved = await realpath(directory).catch(() => null);
    const worktree =
      resolved === null
        ? undefined
        : (await this.deps.store.listForProject(projectId)).find(
            (item) => item.status === 'ACTIVE' && inside(resolved, item.path),
          );
    if (resolved === null || worktree === undefined) {
      throw invalid('cwd', 'Project terminals open in the project folder or one of its worktrees.');
    }
    const project = await this.requireProject(projectId);
    if (!(await this.listed(await this.repositoryRoot(project.workspacePath), worktree.path))) {
      throw invalid('cwd', 'Git no longer lists this worktree.');
    }
    return resolved;
  }

  /** The project of an active worktree rooted at `repositoryRoot`, for Git authorization. */
  async projectOfRoot(repositoryRoot: string): Promise<string | null> {
    const resolved = await realpath(repositoryRoot).catch(() => repositoryRoot);
    const worktree = (await this.deps.store.listOpen()).find(
      (item) => item.status === 'ACTIVE' && item.path === resolved,
    );
    return worktree?.projectId ?? null;
  }

  /** Active worktrees, for repository discovery. */
  async activePaths(): Promise<{ projectId: string; path: string }[]> {
    return (await this.deps.store.listOpen())
      .filter((item) => item.status === 'ACTIVE')
      .map((item) => ({ projectId: item.projectId, path: item.path }));
  }

  async get(worktreeId: string): Promise<ProjectWorktree | null> {
    return this.deps.store.get(worktreeId);
  }

  async merge(input: unknown): Promise<{ worktree: ProjectWorktreeView; operation: GitOperation }> {
    const { worktreeId } = parseInput(MergeWorktreeSchema, input);
    const worktree = await this.requireActive(worktreeId);
    const project = await this.requireProject(worktree.projectId);
    const root = await this.repositoryRoot(project.workspacePath);
    if (!(await this.listed(root, worktree.path))) {
      throw invalid('worktreeId', 'Git no longer lists this worktree. Remove it.');
    }
    const tree = await this.deps.git.workingTree(worktree.path);
    const pending = tree.files.filter(
      (file) => file.staged !== null || (file.unstaged !== null && file.unstaged !== 'untracked'),
    );
    if (pending.length > 0) {
      throw invalid('worktreeId', 'Commit the changes in the worktree before merging.');
    }
    const ahead = await this.deps.git.commitsAhead(root, worktree.baseBranch, worktree.branch);
    if (ahead === null) throw invalid('worktreeId', 'The branches could not be compared.');
    if (ahead === 0) {
      throw invalid(
        'worktreeId',
        `${worktree.baseBranch} already has every commit of this branch.`,
      );
    }
    const main = await this.deps.git.workingTree(root);
    if (main.branch !== worktree.baseBranch) {
      throw invalid(
        'worktreeId',
        `Switch the project folder to ${worktree.baseBranch} before merging (it is on ${main.branch ?? 'a detached HEAD'}).`,
      );
    }
    const operation = await this.deps.git.merge(root, worktree.branch);
    let current = worktree;
    if (operation.status === 'succeeded' && (operation.conflicts?.length ?? 0) === 0) {
      const now = this.now();
      // Stays active: the team or the user may continue and merge again.
      current = { ...worktree, mergedAt: now, updatedAt: now };
      await this.deps.store.update(current);
      this.deps.logger.info('Worktree merged', { worktreeId, projectId: project.id });
    }
    this.changed(project.id);
    return {
      worktree: await this.view(current, root, await this.entries(root)),
      operation,
    };
  }

  async remove(input: unknown): Promise<RemovedWorktree> {
    const value = parseInput(RemoveWorktreeSchema, input);
    const worktree = await this.require(value.worktreeId);
    if (worktree.status === 'REMOVED') {
      return { worktree, branchDeleted: false, note: 'The worktree was already removed.' };
    }
    if (await this.deps.teamActive(worktree.id)) {
      throw invalid('worktreeId', 'A team works in this worktree. Cancel or finish it first.');
    }
    const open = this.terminalsInside(worktree.path);
    if (open > 0) {
      throw invalid(
        'worktreeId',
        `Close the ${open === 1 ? 'terminal' : `${open} terminals`} open in this worktree first.`,
      );
    }
    const project = await this.requireProject(worktree.projectId);
    const root = await this.repositoryRoot(project.workspacePath);
    const entry = (await this.entries(root)).find((item) => item.path === worktree.path);
    const present = entry !== undefined && !entry.prunable;
    if (present) {
      const tree = await this.deps.git.workingTree(worktree.path);
      if (tree.files.length > 0 && !value.discardChanges) {
        const listed = tree.files.slice(0, LISTED_FILES_MAX).map((file) => file.path);
        const more = tree.files.length - listed.length;
        throw new AtlasError('VALIDATION_FAILED', 'Uncommitted changes would be lost.', {
          details: { files: listed, more },
          issues: [
            {
              field: 'discardChanges',
              message: `These changes would be lost: ${listed.join(', ')}${more > 0 ? ` and ${more} more` : ''}. Commit them, or confirm to discard them.`,
            },
          ],
        });
      }
      const operation = await this.deps.git.removeWorktree(root, {
        path: entry.path,
        force: value.discardChanges && tree.files.length > 0,
      });
      if (operation.status !== 'succeeded') {
        throw failed(operation, 'Git could not remove the worktree.');
      }
    } else {
      // Deleted outside ATLAS: Git forgets it.
      await this.deps.git
        .pruneWorktrees(root)
        .catch((error: unknown) =>
          this.deps.logger.warn('Worktrees could not be pruned', { error: describeError(error) }),
        );
    }
    let branchDeleted = false;
    let note: string | null = null;
    if (value.deleteBranch) {
      branchDeleted = await this.deps.git
        .deleteMergedBranch(root, worktree.branch, worktree.baseBranch)
        .catch(() => false);
      if (!branchDeleted) {
        note = `The branch ${worktree.branch} was kept: ${worktree.baseBranch} does not have all its commits.`;
      }
    }
    const now = this.now();
    const removed: ProjectWorktree = {
      ...worktree,
      status: 'REMOVED',
      removedAt: now,
      updatedAt: now,
    };
    await this.deps.store.update(removed);
    this.deps.logger.info('Worktree removed', {
      worktreeId: worktree.id,
      projectId: project.id,
      discarded: value.discardChanges,
      branchDeleted,
    });
    this.changed(project.id);
    return { worktree: removed, branchDeleted, note };
  }

  async openTerminal(input: unknown): Promise<TerminalSession> {
    const { worktreeId } = parseInput(OpenWorktreeTerminalSchema, input);
    const worktree = await this.requireActive(worktreeId);
    const cwd = await this.workingDirectory(worktreeId, worktree.projectId);
    return this.deps.openTerminal({
      projectId: worktree.projectId,
      cwd,
      title: `Worktree · ${worktree.branch.slice(WORKTREE_BRANCH_PREFIX.length)}`.slice(0, 80),
    });
  }

  // ---------------------------------------------------------------------------

  private async view(
    record: ProjectWorktree,
    root: string | null,
    entries: GitWorktreeEntry[],
  ): Promise<ProjectWorktreeView> {
    const entry = entries.find((item) => item.path === record.path);
    const present = entry !== undefined && !entry.prunable;
    let ahead: number | null = null;
    let changedFiles: number | null = null;
    if (present && root !== null) {
      ahead = await this.deps.git
        .commitsAhead(root, record.baseBranch, record.branch)
        .catch(() => null);
      changedFiles = await this.deps.git
        .workingTree(record.path)
        .then((tree) => tree.files.length)
        .catch(() => null);
    }
    return {
      ...record,
      present,
      ahead,
      changedFiles,
      terminals: this.terminalsInside(record.path),
      teamActive: await this.deps.teamActive(record.id).catch(() => false),
    };
  }

  private terminalsInside(folder: string): number {
    return this.deps
      .terminals()
      .filter((session) => session.status === 'RUNNING' && inside(session.currentCwd, folder))
      .length;
  }

  /** Worktrees Git lists, with real paths so they compare with the stored ones. */
  private async entries(root: string): Promise<GitWorktreeEntry[]> {
    const listed = await this.deps.git.worktrees(root).catch(() => [] as GitWorktreeEntry[]);
    return Promise.all(
      listed.map(async (entry) => ({
        ...entry,
        path: await realpath(entry.path).catch(() => entry.path),
      })),
    );
  }

  private async listed(root: string, folder: string): Promise<boolean> {
    const entry = (await this.entries(root)).find((item) => item.path === folder);
    return entry !== undefined && !entry.prunable;
  }

  private async repositoryRoot(workspacePath: string): Promise<string> {
    const status = await this.deps.inspect(workspacePath);
    if (status.state !== 'repository') {
      throw invalid('projectId', 'The project is not a Git repository.');
    }
    return realpath(status.snapshot.repositoryRoot);
  }

  private async require(id: string): Promise<ProjectWorktree> {
    const worktree = await this.deps.store.get(id);
    if (worktree === null) throw invalid('worktreeId', 'The worktree could not be found.');
    return worktree;
  }

  private async requireActive(id: string): Promise<ProjectWorktree> {
    const worktree = await this.require(id);
    if (worktree.status !== 'ACTIVE') {
      throw invalid('worktreeId', 'This worktree was removed.');
    }
    return worktree;
  }

  private async requireProject(projectId: string) {
    const project = await this.deps.project(projectId);
    if (project === null) throw new AtlasError('PROJECT_NOT_FOUND');
    if (!project.available) throw invalid('projectId', 'The project folder is not available.');
    return project;
  }

  private changed(projectId: string): void {
    try {
      this.deps.onChanged?.(projectId);
    } catch (error) {
      this.deps.logger.warn('Worktree listener failed', { error: describeError(error) });
    }
  }

  private now(): string {
    return this.deps.clock.now().toISOString();
  }
}
