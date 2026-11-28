import type { ProjectWorktreeView, TeamRequest, TeamRequestOptions } from '@atlas/contracts';
import {
  Bot,
  FolderGit2,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { useProjects } from '@/hooks/useProjects';
import { cn } from '@/lib/utils';
import { onTerminalLifecycle } from '@/terminal/state/terminal-events';
import { PROVIDER_LABELS, REQUEST_STATUS_LABELS, TEAM_STATUS_LABELS } from '../format';
import { TeamPlanView } from './TeamPlanView';
import { TeamRequestForm } from './TeamRequestForm';
import { WorktreeCard } from './WorktreeCard';

type Selection = { kind: 'new' } | { kind: 'request'; id: string } | { kind: 'worktrees' } | null;

function statusLabel(request: TeamRequest): string {
  if (request.status === 'EXECUTED' && request.teamStatus !== null) {
    return TEAM_STATUS_LABELS[request.teamStatus];
  }
  return REQUEST_STATUS_LABELS[request.status];
}

/**
 * AI Team (PLAN-066 revision 2): requests of a project, saved for later or analyzed by a
 * read-only leader that plans the agents; the user picks each agent's AI instance and runs
 * the team.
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
  const items = projects.items ?? [];
  const [projectId, setProjectId] = useState<string | null>(
    projects.selected?.project.id ?? items[0]?.project.id ?? null,
  );
  const activeProject = projectId ?? projects.selected?.project.id ?? items[0]?.project.id ?? null;
  const [requests, setRequests] = useState<TeamRequest[]>([]);
  const [options, setOptions] = useState<TeamRequestOptions | null>(null);
  const [worktrees, setWorktrees] = useState<ProjectWorktreeView[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const worktreesRef = useRef<ProjectWorktreeView[]>([]);
  useEffect(() => {
    worktreesRef.current = worktrees;
  }, [worktrees]);

  const load = useCallback(async (project: string) => {
    try {
      const [list, next, trees] = await Promise.all([
        unwrap(api().teamRequests.list(project)),
        unwrap(api().teamRequests.options(project)),
        unwrap(api().worktrees.list(project)),
      ]);
      setRequests(list);
      setOptions(next);
      setWorktrees(trees);
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    if (activeProject === null) return;
    const timer = setTimeout(() => void load(activeProject), 0);
    const unsubscribe = onTerminalLifecycle((event) => {
      if (
        (event.type === 'team-request' && event.request.projectId === activeProject) ||
        (event.type === 'team-execution' && event.execution.projectId === activeProject) ||
        (event.type === 'worktrees' && event.projectId === activeProject) ||
        // Commits and changes in a worktree change what it can merge.
        (event.type === 'git' &&
          worktreesRef.current.some((tree) => event.repositoryRoot === tree.path))
      ) {
        void load(activeProject);
      }
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [activeProject, load]);

  const selected =
    selection?.kind === 'request'
      ? (requests.find((request) => request.id === selection.id) ?? null)
      : null;

  const replace = (request: TeamRequest) => {
    setRequests((current) =>
      [request, ...current.filter((item) => item.id !== request.id)].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
    );
    setSelection({ kind: 'request', id: request.id });
    setEditing(false);
  };

  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
      if (activeProject !== null) await load(activeProject);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="team-view">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">AI Team</h1>
        <Select
          value={activeProject ?? undefined}
          onValueChange={(value) => {
            setProjectId(value);
            setSelection(null);
          }}
          disabled={items.length === 0}
        >
          <SelectTrigger className="h-8 w-40 sm:w-56" aria-label="Project">
            <SelectValue placeholder="Choose a project" />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.project.id} value={item.project.id}>
                {item.project.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          disabled={activeProject === null}
          onClick={() => {
            setSelection({ kind: 'new' });
            setEditing(false);
          }}
          data-testid="team-new-request"
        >
          <Plus />
          <span className="hidden sm:inline">New request</span>
        </Button>
      </header>

      {activeProject === null ? (
        <div className="text-muted-foreground flex flex-1 items-center justify-center p-8 text-sm">
          Register a project first.
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <nav
            className="max-h-56 shrink-0 overflow-y-auto border-b lg:max-h-none lg:w-72 lg:border-r lg:border-b-0"
            aria-label="Team requests"
          >
            <div className="border-b p-2">
              <button
                type="button"
                className={cn(
                  'hover:bg-accent flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-2',
                  selection?.kind === 'worktrees' && 'bg-accent',
                )}
                aria-current={selection?.kind === 'worktrees' ? 'true' : undefined}
                onClick={() => setSelection({ kind: 'worktrees' })}
                data-testid="team-worktrees"
              >
                <FolderGit2 className="size-4" aria-hidden="true" />
                <span className="flex-1">Worktrees</span>
                <span className="text-muted-foreground text-xs">{worktrees.length}</span>
              </button>
            </div>
            {requests.length === 0 ? (
              <p className="text-muted-foreground p-4 text-xs">
                No requests yet. Create one, save it for later or let a leader plan it now.
              </p>
            ) : (
              <ul className="flex flex-col p-2">
                {requests.map((request) => {
                  const active = selection?.kind === 'request' && selection.id === request.id;
                  return (
                    <li key={request.id}>
                      <button
                        type="button"
                        className={cn(
                          'hover:bg-accent flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-2',
                          active && 'bg-accent',
                        )}
                        aria-current={active ? 'true' : undefined}
                        onClick={() => {
                          setSelection({ kind: 'request', id: request.id });
                          setEditing(false);
                        }}
                        data-testid="team-request-item"
                      >
                        <span className="truncate font-medium">{request.title}</span>
                        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
                          {request.status === 'ANALYZING' && (
                            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                          )}
                          {statusLabel(request)}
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
          </nav>

          <section className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4" aria-live="polite">
            <div className="mx-auto flex max-w-3xl flex-col gap-4">
              {error && (
                <Alert variant="destructive" role="alert">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              {selection === null && (
                <div className="text-muted-foreground flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm">
                  <Bot className="size-6" aria-hidden="true" />
                  <p>
                    Describe what you need; a leader studies the project and tells you how many
                    agents it takes. You choose the AI instance of each one.
                  </p>
                </div>
              )}
              {selection?.kind === 'worktrees' && (
                <section className="flex flex-col gap-3" aria-labelledby="team-worktrees-title">
                  <h2 id="team-worktrees-title" className="text-base font-semibold">
                    Worktrees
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
                        onChanged={() => void load(activeProject)}
                      />
                    ))
                  )}
                </section>
              )}
              {selection?.kind === 'new' && (
                <TeamRequestForm
                  projectId={activeProject}
                  options={options}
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
                      projectId={activeProject}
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
                              void act(() => unwrap(api().teamRequests.cancel(selected.id)))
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
                              onChanged={() => void load(activeProject)}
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
                              void act(async () => {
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
                              void act(() =>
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
