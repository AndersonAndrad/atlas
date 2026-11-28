import { z } from 'zod';
import { GitRefNameSchema } from './git.js';
import { ProjectIdSchema } from './project.js';

// ---------------------------------------------------------------------------
// Project worktrees (SDD-005 FR-522, PLAN-067). A team works in its own Git worktree, on a
// new branch, so several teams change one project at the same time; the user commits there
// and merges the branch into its base. ATLAS registers every worktree it creates and only
// those: terminals, jobs and teams accept a worktree only when it is registered for the
// project and Git still lists it.
// ---------------------------------------------------------------------------

/**
 * `ACTIVE`: in use, also after a merge (work may continue and be merged again).
 * `REMOVED`: deleted; kept as history.
 */
export const PROJECT_WORKTREE_STATUSES = ['ACTIVE', 'REMOVED'] as const;
export type ProjectWorktreeStatus = (typeof PROJECT_WORKTREE_STATUSES)[number];

/** Prefix of the branches ATLAS creates for teams. */
export const WORKTREE_BRANCH_PREFIX = 'atlas/team/';
export const WORKTREE_SETUP_COMMAND_MAX = 1000;

export interface ProjectWorktree {
  id: string;
  projectId: string;
  /** Absolute path of the worktree folder. */
  path: string;
  branch: string;
  /** The branch it started from and merges into. */
  baseBranch: string;
  /** The AI Team request it was created for; null when created by hand. */
  teamRequestId: string | null;
  status: ProjectWorktreeStatus;
  createdAt: string;
  updatedAt: string;
  /** The last merge into the base branch. */
  mergedAt: string | null;
  removedAt: string | null;
}

/** A worktree as shown: what Git tells now. */
export interface ProjectWorktreeView extends ProjectWorktree {
  /** The folder exists and Git lists it as a worktree of the project. */
  present: boolean;
  /** Commits of the branch that the base does not have; null when Git cannot tell. */
  ahead: number | null;
  /** Files with uncommitted changes (untracked included); null when Git cannot tell. */
  changedFiles: number | null;
  /** Running ATLAS terminals inside the worktree. */
  terminals: number;
  /** A team works there now. */
  teamActive: boolean;
}

const Id = z.uuid();

export const ListWorktreesSchema = z.strictObject({ projectId: ProjectIdSchema });

export const CreateWorktreeSchema = z.strictObject({
  projectId: ProjectIdSchema,
  /** An existing local branch; the project's current branch when absent. */
  baseBranch: GitRefNameSchema.optional(),
  /** Used in the folder and branch names, e.g. the request title. */
  name: z.string().trim().min(1).max(80),
  teamRequestId: Id.optional(),
});
export type CreateWorktreeInput = z.infer<typeof CreateWorktreeSchema>;

export const MergeWorktreeSchema = z.strictObject({ worktreeId: Id });

export const RemoveWorktreeSchema = z.strictObject({
  worktreeId: Id,
  /** Deletes uncommitted changes too (the user confirmed the listed files). */
  discardChanges: z.boolean().default(false),
  /** Deletes the branch when it is merged into the base; never an unmerged branch. */
  deleteBranch: z.boolean().default(true),
});
export type RemoveWorktreeInput = z.input<typeof RemoveWorktreeSchema>;

export const OpenWorktreeTerminalSchema = z.strictObject({ worktreeId: Id });

/** What removing a worktree did; the branch may be kept when it was not merged. */
export interface RemovedWorktree {
  worktree: ProjectWorktree;
  branchDeleted: boolean;
  /** Safe to show, e.g. why the branch was kept. */
  note: string | null;
}

export const WorktreeSetupCommandSchema = z
  .string()
  .trim()
  .min(1)
  .max(WORKTREE_SETUP_COMMAND_MAX)
  .refine((value) => !value.includes('\0'), 'The command cannot contain a NUL character.');
