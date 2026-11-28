import {
  TEAM_ROLE_LABELS,
  type BackgroundJob,
  type GitOperation,
  type ProcessAgent,
  type ProcessOverview,
  type ProcessTerminal,
  type TaskExecution,
  type TeamExecution,
  type TerminalCloseInfo,
  type TerminalSession,
} from '@atlas/contracts';
import { shellCommand, type ProcessEntry } from './adapters/process-commands.js';

const COMMAND_MAX = 300;
const PROVIDER_NAMES = { claude: 'Claude Code', codex: 'Codex' } as const;

export interface ProcessOverviewSources {
  terminals(): TerminalSession[];
  closeInfo(terminalId: string): TerminalCloseInfo;
  processes(): Promise<ProcessEntry[]>;
  projectNames(): Promise<Map<string, string>>;
  jobs(): BackgroundJob[];
  taskExecutions(): Promise<TaskExecution[]>;
  teams(): Promise<TeamExecution[]>;
  /** Titles by task id; tasks that cannot be read are left out. */
  taskTitles(
    owners: { taskId: string; projectId: string | null; workspacePath: string | null }[],
  ): Promise<Map<string, string>>;
  gitOperations(): GitOperation[];
  redact(text: string): string;
  now(): Date;
}

const cut = (text: string) =>
  text.length > COMMAND_MAX ? `${text.slice(0, COMMAND_MAX - 1)}…` : text;

/**
 * Everything ATLAS runs now, in one list (PLAN-068): terminals with their foreground
 * program and command, unfinished background jobs, AI task runs and teams, and running Git
 * operations. Nothing is stored; command lines are masked for credentials.
 */
export async function processOverview(sources: ProcessOverviewSources): Promise<ProcessOverview> {
  const running = sources.terminals().filter((session) => session.status === 'RUNNING');
  const [entries, names, runs, teams] = await Promise.all([
    running.length === 0 ? Promise.resolve([]) : sources.processes(),
    sources.projectNames(),
    sources.taskExecutions(),
    sources.teams(),
  ]);
  const titles = await sources.taskTitles([...runs, ...teams]);

  const terminals: ProcessTerminal[] = running.map((session) => {
    const info = sources.closeInfo(session.id);
    const command =
      info.requiresConfirmation && session.pid !== undefined
        ? shellCommand(entries, session.pid)
        : null;
    return {
      terminalId: session.id,
      title: session.title,
      projectId: session.projectId,
      projectName: session.projectId === null ? null : (names.get(session.projectId) ?? null),
      cwd: session.currentCwd,
      busy: info.requiresConfirmation,
      processName: info.requiresConfirmation ? (info.processName ?? null) : null,
      commandLine: command === null ? null : cut(sources.redact(command)),
      createdAt: session.createdAt,
    };
  });

  // Team members are task runs too: they are listed under their team.
  const stageRuns = new Set(
    teams.flatMap((team) => team.stages.flatMap((stage) => stage.executionIds)),
  );
  const agents: ProcessAgent[] = [
    ...runs
      .filter((run) => !stageRuns.has(run.id))
      .map((run) => ({
        kind: 'task-execution' as const,
        id: run.id,
        title: `${PROVIDER_NAMES[run.provider]} · ${titles.get(run.taskId) ?? 'task'}`,
        status: run.status,
        projectId: run.projectId,
        terminalId: run.terminalId,
        taskId: run.taskId,
        worktreePath: null,
      })),
    ...teams.map((team) => {
      const index = team.currentStage;
      const stage = index === null ? null : (team.stages[index] ?? null);
      return {
        kind: 'team' as const,
        id: team.id,
        title:
          `Team · ${titles.get(team.taskId) ?? 'task'}` +
          (stage === null || index === null
            ? ''
            : ` · agent ${index + 1} of ${team.stages.length} (${TEAM_ROLE_LABELS[stage.role]})`),
        status: team.status,
        projectId: team.projectId,
        terminalId: stage?.terminalId ?? null,
        taskId: team.taskId,
        worktreePath: team.worktree?.path ?? null,
      };
    }),
  ];

  const jobs = sources.jobs().map((job) => ({
    id: job.id,
    type: job.type,
    status: job.status,
    title: job.title,
    stage: job.progress.stage,
    percent: job.progress.percent,
    projectId: job.projectId,
    startedAt: job.startedAt,
  }));

  const git = sources
    .gitOperations()
    .filter((operation) => operation.status === 'running' || operation.status === 'queued')
    .map((operation) => ({
      id: operation.id,
      kind: operation.kind,
      repositoryRoot: operation.repositoryRoot,
      status: operation.status,
      startedAt: operation.startedAt,
    }));

  return {
    generatedAt: sources.now().toISOString(),
    terminals,
    jobs,
    agents,
    git,
    active:
      terminals.filter((terminal) => terminal.busy).length +
      jobs.length +
      agents.length +
      git.length,
  };
}
