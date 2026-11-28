import type { JobStatus, JobType } from './jobs.js';
import type { GitOperationKind } from './git.js';

// ---------------------------------------------------------------------------
// Processes overview (PLAN-068): everything ATLAS runs right now in one list, read on
// demand. Command lines are masked for credentials before they leave the Engine.
// ---------------------------------------------------------------------------

export interface ProcessTerminal {
  terminalId: string;
  title: string;
  projectId: string | null;
  projectName: string | null;
  cwd: string;
  /** A program other than the idle shell runs in the foreground. */
  busy: boolean;
  /** The foreground program, e.g. "node"; null when idle or unknown. */
  processName: string | null;
  /** What the shell started, e.g. "pnpm run test"; null when idle or not readable. */
  commandLine: string | null;
  createdAt: string;
}

export interface ProcessJob {
  id: string;
  type: JobType;
  status: JobStatus;
  title: string;
  stage: string | null;
  percent: number | null;
  projectId: string | null;
  startedAt: string | null;
}

export interface ProcessAgent {
  kind: 'task-execution' | 'team';
  id: string;
  /** e.g. "Claude Code · Store preferences" or "Team · agent 2 of 3 (Backend Engineer)". */
  title: string;
  status: string;
  projectId: string | null;
  terminalId: string | null;
  taskId: string;
  /** The team's worktree folder, when it has one. */
  worktreePath: string | null;
}

export interface ProcessGitOperation {
  id: string;
  kind: GitOperationKind;
  repositoryRoot: string;
  status: string;
  startedAt: string;
}

export interface ProcessOverview {
  generatedAt: string;
  terminals: ProcessTerminal[];
  jobs: ProcessJob[];
  agents: ProcessAgent[];
  git: ProcessGitOperation[];
  /** Busy terminals, unfinished jobs, active agents and running Git operations. */
  active: number;
}
