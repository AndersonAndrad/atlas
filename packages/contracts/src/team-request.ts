import { z } from 'zod';
import { AI_PROVIDERS, type AiProvider } from './context.js';
import { GitRefNameSchema } from './git.js';
import { ProjectIdSchema } from './project.js';
import {
  TEAM_ADVANCE_MODES,
  TEAM_STAGES_MAX,
  TeamWaveSchema,
  type TeamExecutionStatus,
  type TeamRole,
} from './team.js';
import { WorktreeSetupCommandSchema } from './worktree.js';

// ---------------------------------------------------------------------------
// AI Team (SDD-005 Milestone B, part 1; PLAN-066 revision 2). The user describes what is
// needed; a leader (Claude Code or Codex, read-only) plans the agents and their tasks; the
// user chooses the AI instance of each agent and runs the team. Requests can be saved as
// drafts and analyzed later.
// ---------------------------------------------------------------------------

export const TEAM_REQUEST_CONTEXT_MAX = 100_000;
export const TEAM_REQUEST_TITLE_MAX = 200;
export const TEAM_REQUEST_ANSWERS_MAX = 10_000;
/** Tasks a leader plan may hold, across its agents (PLAN-066 Q4). */
export const TEAM_PLAN_TASKS_MAX = 12;
export const TEAM_PLAN_BRIEF_MAX = 2500;
/** The leader's analysis stops after this long. */
export const TEAM_LEADER_TIMEOUT_MINUTES = 20;

/**
 * `DRAFT`: saved for later, never analyzed (or edited since). `ANALYZING`: the leader runs.
 * `PLANNED`: a plan awaits the user. `ANALYSIS_FAILED`: the last analysis did not produce a
 * plan. `EXECUTED`: the team was started; its progress is the team execution's.
 */
export const TEAM_REQUEST_STATUSES = [
  'DRAFT',
  'ANALYZING',
  'PLANNED',
  'ANALYSIS_FAILED',
  'EXECUTED',
] as const;
export type TeamRequestStatus = (typeof TEAM_REQUEST_STATUSES)[number];

export interface TeamPlanTask {
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  /** Paths relative to the project folder that the leader expects to change or read. */
  files: string[];
}

export interface TeamPlanAgent {
  /** Stable within the plan, e.g. "agent-1". */
  key: string;
  role: TeamRole;
  /** Why the leader wants this agent. */
  reason: string;
  /** What the leader tells the agent to do; it is the agent's assignment. */
  brief: string;
  tasks: TeamPlanTask[];
  /**
   * Agents with the same wave run at the same time (SDD-028); null or absent: the agent runs
   * alone. Absent in plans stored before 0.57.0.
   */
  wave?: number | null;
}

/** What the leader proposes, as validated by ATLAS. Agents run in this order. */
export interface TeamLeaderPlan {
  summary: string;
  agents: TeamPlanAgent[];
  risks: string[];
  /** What the leader could not decide alone; the user answers and analyzes again. */
  questions: string[];
  /** What ATLAS removed or changed while validating the plan, e.g. paths outside the project. */
  warnings: string[];
}

export interface TeamRequestLeader {
  provider: AiProvider;
  /** An account profile of the provider; the CLI's own configuration when null. */
  profileId: string | null;
}

export interface TeamRequest {
  id: string;
  projectId: string;
  title: string;
  /** What the user needs; credentials are masked before it is stored. */
  context: string;
  leader: TeamRequestLeader;
  status: TeamRequestStatus;
  plan: TeamLeaderPlan | null;
  /** The user's answers to the leader's questions, sent with the next analysis. */
  answers: string | null;
  /** The job of the running or last analysis. */
  jobId: string | null;
  /** Why the last analysis failed; safe to show. */
  failure: string | null;
  /** The shared-context task and team execution created when the team was started. */
  taskId: string | null;
  teamExecutionId: string | null;
  /** Status of that team execution when the request was read; null before it exists. */
  teamStatus: TeamExecutionStatus | null;
  /** The worktree the team works in (PLAN-067); null in the project folder. */
  worktreeId: string | null;
  /**
   * Set while a worktree is prepared before the team starts (its setup command runs as a
   * job), or when that preparation failed; null otherwise.
   */
  preparation: {
    jobId: string | null;
    /** Why the preparation failed; safe to show. Run the team again to retry. */
    failure: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
  analyzedAt: string | null;
}

/** What the AI Team screen offers for a project: leaders and the account profiles. */
export interface TeamRequestOptions {
  providers: { provider: AiProvider; available: boolean; reason: string | null }[];
  profiles: {
    id: string;
    provider: AiProvider;
    displayName: string;
    /** Highest current limit window use, 0–100; null when unknown. */
    usedPercent: number | null;
    limited: boolean;
  }[];
  /** The leader chosen last in this project (PLAN-066 Q2); null before the first request. */
  lastLeader: TeamRequestLeader | null;
  /** What a worktree can start from (PLAN-067); null when the project is not a Git repository. */
  git: {
    currentBranch: string | null;
    branches: string[];
    /** From the lockfile, e.g. "pnpm install --frozen-lockfile"; null when none is known. */
    suggestedSetupCommand: string | null;
  } | null;
}

const Title = z
  .string()
  .trim()
  .min(1, 'Give the request a title.')
  .max(TEAM_REQUEST_TITLE_MAX)
  .refine((value) => !/[\p{Cc}]/u.test(value), 'The title cannot contain control characters.');
const Context = z
  .string()
  .trim()
  .min(1, 'Describe what the team should do.')
  .max(TEAM_REQUEST_CONTEXT_MAX, `Use at most ${TEAM_REQUEST_CONTEXT_MAX} characters.`);
const Id = z.uuid();
const LeaderSchema = z.strictObject({
  provider: z.enum(AI_PROVIDERS),
  profileId: Id.nullable(),
});

export const TeamRequestIdSchema = z.uuid({ message: 'Invalid team request.' });

export const ListTeamRequestsSchema = z.strictObject({ projectId: ProjectIdSchema });

export const CreateTeamRequestSchema = z.strictObject({
  projectId: ProjectIdSchema,
  title: Title,
  context: Context,
  leader: LeaderSchema,
  /** False saves a draft for later; true also starts the leader. */
  analyze: z.boolean(),
});
export type CreateTeamRequestInput = z.infer<typeof CreateTeamRequestSchema>;

/** Changing the title, context or leader of a request that is not running or executed. */
export const UpdateTeamRequestSchema = z.strictObject({
  id: Id,
  title: Title.optional(),
  context: Context.optional(),
  leader: LeaderSchema.optional(),
});
export type UpdateTeamRequestInput = z.infer<typeof UpdateTeamRequestSchema>;

export const AnalyzeTeamRequestSchema = z.strictObject({
  id: Id,
  /** Answers to the leader's questions; kept with the request. */
  answers: z.string().trim().max(TEAM_REQUEST_ANSWERS_MAX).nullable().optional(),
});
export type AnalyzeTeamRequestInput = z.infer<typeof AnalyzeTeamRequestSchema>;

/**
 * Starting the team: the AI instance of each kept agent, in the plan's order. The tasks of
 * an agent left out go to the agent before it, or to the next one (PLAN-066 Q3).
 */
export const ExecuteTeamRequestSchema = z.strictObject({
  id: Id,
  /** One id per confirmation: a repeated click returns the same team. */
  executionRequestId: Id,
  agents: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(40),
        provider: z.enum(AI_PROVIDERS),
        profileId: Id.nullable(),
        /**
         * The user's grouping (SDD-028): a wave, or null to run the agent alone. Absent: the
         * leader's wave.
         */
        wave: TeamWaveSchema.nullable().optional(),
      }),
    )
    .min(1, 'Keep at least one agent.')
    .max(TEAM_STAGES_MAX)
    .refine(
      (agents) => new Set(agents.map((agent) => agent.key)).size === agents.length,
      'Each agent can appear once.',
    ),
  advance: z.enum(TEAM_ADVANCE_MODES).default('automatic'),
  /**
   * Run the team in a new worktree (PLAN-067 Q3: the default in Git projects); null runs it
   * in the project folder.
   */
  worktree: z
    .strictObject({
      baseBranch: GitRefNameSchema.optional(),
      /** Runs in the worktree, as a job, before the first agent starts. */
      setupCommand: WorktreeSetupCommandSchema.nullable(),
    })
    .nullable()
    .default(null),
});
export type ExecuteTeamRequestInput = z.input<typeof ExecuteTeamRequestSchema>;
