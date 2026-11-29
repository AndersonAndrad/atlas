import type { TeamRequest } from '@atlas/contracts';
import {
  AlertCircle,
  Bot,
  FolderGit2,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  RotateCw,
  Sparkles,
  Trash2,
  X,
  BotMessageSquare,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { openInAgents } from '@/agents/navigation';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { useProjects } from '@/hooks/useProjects';
import { cn } from '@/lib/utils';
import { PROVIDER_LABELS, REQUEST_STATUS_LABELS, TEAM_STATUS_LABELS } from '../format';
import { useTeamProjects } from '../hooks/useTeamProjects';
import {
  EMPTY_PROJECT_DATA,
  groupRequests,
  REQUEST_FILTER_LABELS,
  REQUEST_FILTERS,
  REQUEST_PHASE_LABELS,
  requestPhase,
  type TeamRequestFilter,
} from '../requests-view';
import { TeamPlanView } from './TeamPlanView';
import { TeamRequestForm } from './TeamRequestForm';
import { WorktreeCard } from './WorktreeCard';

type Selection =
  | { kind: 'new'; projectId: string }
  | { kind: 'request'; projectId: string; id: string }
  | { kind: 'worktrees'; projectId: string }
  | null;

function statusLabel(request: TeamRequest): string {
  if (request.status === 'EXECUTED' && request.teamStatus !== null) {
    return TEAM_STATUS_LABELS[request.teamStatus];
  }
  return REQUEST_STATUS_LABELS[request.status];
}

/**
 * AI Team (PLAN-066 revision 2, PLAN-071): requests of every project, grouped by project and
 * filtered by phase, saved for later or analyzed by a read-only leader that plans the agents;
 * the user picks each agent's AI instance and runs the team.
 */
export function TeamView({
  projects,
  onOpenTask,
  onOpenGit,
}: {
  projects: ReturnType<typeof useProjects>;
  onOpenTask: (projectId: string, taskId: string) => void;
  /** Reviews a worktree in the Git view (PLAN-067). */
  onOpenGit: (repositoryRoot: string) => void;
}) {
  const projectList = useMemo(
    () => (projects.items ?? []).map((item) => ({ id: item.project.id, name: item.project.name })),
    [projects.items],
  );
  const projectIds = useMemo(() => projectList.map((project) => project.id), [projectList]);
  const { data, reload, upsert } = useTeamProjects(projectIds);
  const [filter, setFilter] = useState<TeamRequestFilter>('all');
  const [selection, setSelection] = useState<Selection>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const groups = groupRequests(projectList, data, filter);
  // A selection whose project was removed is dropped.
  const current =
    selection !== null && selection.kind !== 'new' && !projectIds.includes(selection.projectId)
      ? null
      : selection;
  const selectedProject = current !== null && current.kind !== 'new' ? current.projectId : null;
  const projectData =
    selectedProject === null ? null : (data[selectedProject] ?? EMPTY_PROJECT_DATA);
  const options = projectData?.options ?? null;
  const worktrees = projectData?.worktrees ?? [];
  const selected =
    current?.kind === 'request'
      ? (projectData?.requests.find((request) => request.id === current.id) ?? null)
      : null;
  // A new request starts in the project of the selected request, else the selected project.
  const defaultProject =
    selectedProject ?? projects.selected?.project.id ?? projectList[0]?.id ?? null;

  const replace = (request: TeamRequest) => {
    upsert(request);
    setSelection({ kind: 'request', projectId: request.projectId, id: request.id });
    setEditing(false);
    void reload(request.projectId);
  };

  const act = async (projectId: string, work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(errorMessage(caught));
    }
    await reload(projectId);
  };

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="team-view">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">AI Team</h1>
        <Button
          size="sm"
          disabled={defaultProject === null}
          onClick={() => {
            if (defaultProject === null) return;
            setSelection({ kind: 'new', projectId: defaultProject });
            setEditing(false);
            setError(null);
          }}
          data-testid="team-new-request"
        >
          <Plus />
          <span className="hidden sm:inline">New request</span>
        </Button>
      </header>

      {projectList.length === 0 ? (
        <div className="text-muted-foreground flex flex-1 items-center justify-center p-8 text-sm">
          Register a project first.
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <nav
            className="flex max-h-72 shrink-0 flex-col border-b lg:max-h-none lg:w-80 lg:border-r lg:border-b-0"
            aria-label="Team requests"
          >
            <div
              className="flex shrink-0 gap-1 border-b p-2"
              role="group"
              aria-label="Show requests"
              data-testid="team-request-filter"
            >
              {REQUEST_FILTERS.map((value) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={filter === value ? 'secondary' : 'ghost'}
                  className="h-7 flex-1"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                  data-filter={value}
                >
                  {REQUEST_FILTER_LABELS[value]}
                </Button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {groups.length === 0 && (
                <p className="text-muted-foreground p-4 text-xs">
                  No {filter === 'planning' ? 'request in planning' : 'running team'} in any
                  project.
                </p>
              )}
              {groups.map((group) => {
                const headingId = `team-project-${group.projectId}`;
                const worktreesActive =
                  current?.kind === 'worktrees' && current.projectId === group.projectId;
                return (
                  <section
                    key={group.projectId}
                    className="border-b p-2 last:border-b-0"
                    aria-labelledby={headingId}
                    data-testid="team-project-group"
                  >
                    <div className="flex items-center gap-2 px-2.5 pt-1 pb-1.5">
                      <h2
                        id={headingId}
                        className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide uppercase"
                        title={group.projectName}
                      >
                        {group.projectName}
                      </h2>
                      {group.loading && (
                        <Loader2
                          className="text-muted-foreground size-3 animate-spin"
                          aria-label="Loading"
                        />
                      )}
                      <span className="text-muted-foreground text-xs">
                        {group.requests.length}
                        {filter !== 'all' && ` / ${group.total}`}
                        <span className="sr-only"> requests</span>
                      </span>
                    </div>
                    {group.error !== null && (
                      <div
                        className="text-destructive flex items-start gap-1.5 px-2.5 py-1 text-xs"
                        role="alert"
                      >
                        <AlertCircle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1 break-words">{group.error}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5"
                          disabled={group.loading}
                          onClick={() => void reload(group.projectId)}
                        >
                          <RotateCw />
                          Retry
                        </Button>
                      </div>
                    )}
                    <button
                      type="button"
                      className={cn(
                        'hover:bg-accent flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm outline-none focus-visible:ring-2',
                        worktreesActive && 'bg-accent',
                      )}
                      aria-current={worktreesActive ? 'true' : undefined}
                      onClick={() => {
                        setSelection({ kind: 'worktrees', projectId: group.projectId });
                        setError(null);
                      }}
                      data-testid="team-worktrees"
                    >
                      <FolderGit2 className="size-4" aria-hidden="true" />
                      <span className="flex-1">Worktrees</span>
                      <span className="text-muted-foreground text-xs">{group.worktrees}</span>
                    </button>
                    {group.requests.length === 0 ? (
                      !group.loading &&
                      group.error === null && (
                        <p className="text-muted-foreground px-2.5 py-1.5 text-xs">
                          No requests yet.
                        </p>
                      )
                    ) : (
                      <ul className="flex flex-col">
                        {group.requests.map((request) => {
                          const active = current?.kind === 'request' && current.id === request.id;
                          const phase = requestPhase(request);
                          return (
                            <li key={request.id}>
                              <button
                                type="button"
                                className={cn(
                                  'hover:bg-accent flex w-full flex-col gap-1 rounded-md px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-2',
                                  active && 'bg-accent',
                                )}
                                aria-current={active ? 'true' : undefined}
                                onClick={() => {
                                  setSelection({
                                    kind: 'request',
                                    projectId: request.projectId,
                                    id: request.id,
                                  });
                                  setEditing(false);
                                  setError(null);
                                }}
                                data-testid="team-request-item"
                              >
                                <span className="truncate font-medium">{request.title}</span>
                                <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
                                  <Badge
                                    variant={phase === 'started' ? 'default' : 'outline'}
                                    className="px-1.5 py-0 text-[10px]"
                                    data-testid="team-request-phase"
                                  >
                                    {REQUEST_PHASE_LABELS[phase]}
                                  </Badge>
                                  {request.status === 'ANALYZING' && (
                                    <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                                  )}
                                  {/* The status adds nothing when it repeats the phase. */}
                                  {statusLabel(request) !== REQUEST_PHASE_LABELS[phase] &&
                                    statusLabel(request)}
                                  {request.plan !== null && (
                                    <span className="flex items-center gap-0.5">
                                      · <Bot className="size-3" aria-hidden="true" />
                                      {request.plan.agents.length}
                                      <span className="sr-only"> agents</span>
                                    </span>
                                  )}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          </nav>

          <section className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4" aria-live="polite">
            <div className="mx-auto flex max-w-3xl flex-col gap-4">
              {error && (
                <Alert variant="destructive" role="alert">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              {(current === null || (current.kind === 'request' && selected === null)) && (
                <div className="text-muted-foreground flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm">
                  <Bot className="size-6" aria-hidden="true" />
                  <p>
                    Describe what you need; a leader studies the project and tells you how many
                    agents it takes. You choose the AI instance of each one.
                  </p>
                </div>
              )}
              {current?.kind === 'worktrees' && (
                <section className="flex flex-col gap-3" aria-labelledby="team-worktrees-title">
                  <h2 id="team-worktrees-title" className="text-base font-semibold break-words">
                    Worktrees ·{' '}
                    {projectList.find((project) => project.id === current.projectId)?.name}
                  </h2>
                  <p className="text-muted-foreground text-xs">
                    Each team that runs isolated works in its own worktree, so teams change the
                    project at the same time. Review and commit there, then merge.
                  </p>
                  {worktrees.length === 0 ? (
                    <p className="text-muted-foreground text-sm">No worktrees yet.</p>
                  ) : (
                    worktrees.map((tree) => (
                      <WorktreeCard
                        key={tree.id}
                        worktree={tree}
                        onOpenGit={onOpenGit}
                        onChanged={() => void reload(current.projectId)}
                      />
                    ))
                  )}
                </section>
              )}
              {current?.kind === 'new' && (
                <TeamRequestForm
                  projects={projectList}
                  projectId={current.projectId}
                  options={data[current.projectId]?.options ?? null}
                  request={null}
                  onSaved={replace}
                  onCancel={() => setSelection(null)}
                />
              )}
              {selected !== null && (
                <>
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <h2 className="text-base font-semibold break-words">{selected.title}</h2>
                      <p className="text-muted-foreground text-xs">
                        Leader: {PROVIDER_LABELS[selected.leader.provider]}
                        {selected.leader.profileId !== null &&
                          ` · ${options?.profiles.find((profile) => profile.id === selected.leader.profileId)?.displayName ?? 'account removed'}`}
                      </p>
                    </div>
                    <Badge variant="outline" data-testid="team-request-status">
                      {statusLabel(selected)}
                    </Badge>
                  </div>

                  {editing ? (
                    <TeamRequestForm
                      projects={projectList}
                      projectId={selected.projectId}
                      options={options}
                      request={selected}
                      onSaved={replace}
                      onCancel={() => setEditing(false)}
                    />
                  ) : (
                    <>
                      {selected.failure !== null && selected.status === 'ANALYSIS_FAILED' && (
                        <Alert variant="destructive" role="alert">
                          <AlertDescription>{selected.failure}</AlertDescription>
                        </Alert>
                      )}
                      {selected.status === 'ANALYZING' && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
                          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                          <span className="flex-1">
                            The leader is studying the project. This can take a few minutes; it also
                            appears in Operations.
                          </span>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              void act(selected.projectId, () =>
                                unwrap(api().teamRequests.cancel(selected.id)),
                              )
                            }
                          >
                            <X />
                            Cancel
                          </Button>
                        </div>
                      )}
                      {selected.status === 'PLANNED' && selected.plan !== null && (
                        <TeamPlanView
                          key={`${selected.id}:${selected.analyzedAt ?? ''}`}
                          request={selected}
                          options={options}
                          onChanged={replace}
                        />
                      )}
                      {selected.worktreeId !== null &&
                        worktrees
                          .filter((tree) => tree.id === selected.worktreeId)
                          .map((tree) => (
                            <WorktreeCard
                              key={tree.id}
                              worktree={tree}
                              onOpenGit={onOpenGit}
                              onChanged={() => void reload(selected.projectId)}
                            />
                          ))}
                      {selected.status === 'EXECUTED' && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
                          <span className="flex-1">
                            {selected.plan?.agents.length ?? 0} agents were started on the task of
                            this request.
                          </span>
                          {selected.taskId !== null && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => onOpenTask(selected.projectId, selected.taskId!)}
                            >
                              <ListChecks />
                              Open task
                            </Button>
                          )}
                          {selected.taskId !== null && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => openInAgents({ taskId: selected.taskId! })}
                              data-testid="team-open-agents"
                            >
                              <BotMessageSquare />
                              Open in Agents
                            </Button>
                          )}
                        </div>
                      )}
                      <details className="text-xs">
                        <summary className="cursor-pointer select-none">What you asked</summary>
                        <pre className="bg-muted/40 mt-2 max-h-80 overflow-auto rounded-md p-3 whitespace-pre-wrap">
                          {selected.context}
                        </pre>
                      </details>
                      <div className="flex flex-wrap justify-end gap-2">
                        {(selected.status === 'DRAFT' ||
                          selected.status === 'PLANNED' ||
                          selected.status === 'ANALYSIS_FAILED') && (
                          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                            <Pencil />
                            Edit
                          </Button>
                        )}
                        {selected.status !== 'ANALYZING' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              void act(selected.projectId, async () => {
                                await unwrap(api().teamRequests.remove(selected.id));
                                setSelection(null);
                              })
                            }
                            data-testid="team-request-remove"
                          >
                            <Trash2 />
                            Remove
                          </Button>
                        )}
                        {(selected.status === 'DRAFT' || selected.status === 'ANALYSIS_FAILED') && (
                          <Button
                            size="sm"
                            onClick={() =>
                              void act(selected.projectId, () =>
                                unwrap(api().teamRequests.analyze({ id: selected.id })),
                              )
                            }
                            data-testid="team-request-analyze-saved"
                          >
                            <Sparkles />
                            Analyze
                          </Button>
                        )}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
