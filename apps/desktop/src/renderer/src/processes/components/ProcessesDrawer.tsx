import type { ProcessOverview } from '@atlas/contracts';
import { Activity, Bot, FolderGit2, ListTodo, SquareTerminal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { relativeTime } from '@/components/git/git-format';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { onTerminalLifecycle } from '@/terminal/state/terminal-events';

/** While the drawer is open (PLAN-068 R3). */
const REFRESH_MS = 3000;

export interface ProcessesActions {
  onOpenTerminal: (terminalId: string) => void;
  onOpenJob: (jobId: string) => void;
  onOpenTask: (projectId: string | null, taskId: string) => void;
  onOpenGitOperations: (repositoryRoot: string) => void;
}

/** The overview, read now; reloaded on activity events so the toolbar count stays current. */
function useProcessOverview(open: boolean) {
  const [overview, setOverview] = useState<ProcessOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const load = useCallback(() => {
    const request = ++latest.current;
    unwrap(api().processes.overview()).then(
      (value) => {
        if (request !== latest.current) return;
        setOverview(value);
        setError(null);
      },
      (caught: unknown) => request === latest.current && setError(errorMessage(caught)),
    );
  }, []);

  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Activity events can come in bursts: one reload per second at most.
    const soon = () => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        load();
      }, 1000);
    };
    const unsubscribe = onTerminalLifecycle((event) => {
      if (
        event.type === 'jobs' ||
        event.type === 'task-execution' ||
        event.type === 'team-execution' ||
        event.type === 'git-operation' ||
        event.type === 'session' ||
        event.type === 'removed' ||
        event.type === 'terminal-activity'
      ) {
        soon();
      }
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    load();
    const interval = setInterval(load, REFRESH_MS);
    return () => clearInterval(interval);
  }, [open, load]);

  return { overview, error };
}

function Group({
  title,
  icon,
  count,
  children,
}: {
  title: string;
  icon: ReactNode;
  count: number;
  children: ReactNode;
}) {
  const id = `processes-${title.toLowerCase().replace(/\s+/g, '-')}`;
  return (
    <section className="flex flex-col gap-2" aria-labelledby={id}>
      <h3 id={id} className="flex items-center gap-2 text-sm font-semibold">
        {icon}
        {title} <span className="text-muted-foreground font-normal">({count})</span>
      </h3>
      {count === 0 ? (
        <p className="text-muted-foreground text-xs">Nothing running.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">{children}</ul>
      )}
    </section>
  );
}

function Row({
  title,
  detail,
  meta,
  action,
  onAction,
  testId,
}: {
  title: string;
  detail: string | null;
  meta: string | null;
  action: string;
  onAction: () => void;
  testId: string;
}) {
  return (
    <li className="flex items-start gap-2 rounded-md border p-2" data-testid={testId}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium" title={title}>
          {title}
        </span>
        {detail && (
          <code className="text-muted-foreground truncate text-xs" title={detail}>
            {detail}
          </code>
        )}
        {meta && <span className="text-muted-foreground truncate text-xs">{meta}</span>}
      </div>
      <Button variant="ghost" size="xs" onClick={onAction}>
        {action}
      </Button>
    </li>
  );
}

/**
 * What ATLAS runs now, in one place (PLAN-068): terminals with their foreground command,
 * AI runs and teams, background jobs and Git operations. Opens from the left; each item
 * leads to where it is managed.
 */
export function ProcessesDrawer({
  open,
  onOpenChange,
  overview,
  error,
  actions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  overview: ProcessOverview | null;
  error: string | null;
  actions: ProcessesActions;
}) {
  const go = (action: () => void) => {
    onOpenChange(false);
    action();
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        className="w-full overflow-y-auto sm:max-w-md"
        data-testid="processes-drawer"
      >
        <SheetHeader>
          <SheetTitle>Processes</SheetTitle>
          <SheetDescription>
            Everything ATLAS runs now
            {overview !== null && ` · updated ${relativeTime(overview.generatedAt)}`}.
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-4 pb-6">
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {overview === null ? (
            <p className="text-muted-foreground text-sm">Loading…</p>
          ) : (
            <>
              <Group
                title="Terminals"
                icon={<SquareTerminal className="size-4" aria-hidden="true" />}
                count={overview.terminals.length}
              >
                {overview.terminals.map((terminal) => (
                  <Row
                    key={terminal.terminalId}
                    testId="process-terminal"
                    title={`${terminal.title}${terminal.projectName ? ` · ${terminal.projectName}` : ''}`}
                    detail={
                      terminal.busy
                        ? (terminal.commandLine ?? terminal.processName ?? 'A program is running')
                        : null
                    }
                    meta={`${terminal.busy ? 'Running' : 'Idle shell'} · ${terminal.cwd}`}
                    action="Open"
                    onAction={() => go(() => actions.onOpenTerminal(terminal.terminalId))}
                  />
                ))}
              </Group>
              <Group
                title="AI agents and teams"
                icon={<Bot className="size-4" aria-hidden="true" />}
                count={overview.agents.length}
              >
                {overview.agents.map((agent) => (
                  <Row
                    key={agent.id}
                    testId="process-agent"
                    title={agent.title}
                    detail={agent.worktreePath}
                    meta={agent.status.toLowerCase().replace(/_/g, ' ')}
                    action={agent.terminalId !== null ? 'Terminal' : 'Task'}
                    onAction={() =>
                      go(() =>
                        agent.terminalId !== null
                          ? actions.onOpenTerminal(agent.terminalId)
                          : actions.onOpenTask(agent.projectId, agent.taskId),
                      )
                    }
                  />
                ))}
              </Group>
              <Group
                title="Background jobs"
                icon={<ListTodo className="size-4" aria-hidden="true" />}
                count={overview.jobs.length}
              >
                {overview.jobs.map((job) => (
                  <Row
                    key={job.id}
                    testId="process-job"
                    title={job.title}
                    detail={job.stage}
                    meta={`${job.type.toLowerCase()} · ${job.status.toLowerCase()}${
                      job.percent === null ? '' : ` · ${Math.round(job.percent)}%`
                    }${job.startedAt ? ` · started ${relativeTime(job.startedAt)}` : ''}`}
                    action="Open"
                    onAction={() => go(() => actions.onOpenJob(job.id))}
                  />
                ))}
              </Group>
              <Group
                title="Git operations"
                icon={<FolderGit2 className="size-4" aria-hidden="true" />}
                count={overview.git.length}
              >
                {overview.git.map((operation) => (
                  <Row
                    key={operation.id}
                    testId="process-git"
                    title={operation.kind.replace(/-/g, ' ')}
                    detail={operation.repositoryRoot}
                    meta={`${operation.status} · started ${relativeTime(operation.startedAt)}`}
                    action="Open"
                    onAction={() => go(() => actions.onOpenGitOperations(operation.repositoryRoot))}
                  />
                ))}
              </Group>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The toolbar button of the processes drawer, with how many things run now (PLAN-068 Q2).
 * Owns the drawer, so the count and the list come from the same overview.
 */
export function ProcessesButton({ actions }: { actions: ProcessesActions }) {
  const [open, setOpen] = useState(false);
  const { overview, error } = useProcessOverview(open);
  const active = overview?.active ?? 0;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-8 gap-1.5 px-2"
        onClick={() => setOpen(true)}
        aria-label={active === 0 ? 'Processes' : `Processes: ${active} running`}
        title="Everything ATLAS runs now"
        data-testid="processes-button"
      >
        <Activity className="size-4" />
        {active > 0 && (
          <span className="bg-primary text-primary-foreground min-w-4 rounded-full px-1 text-[10px] leading-4 font-semibold tabular-nums">
            {active > 99 ? '99+' : active}
          </span>
        )}
      </Button>
      <ProcessesDrawer
        open={open}
        onOpenChange={setOpen}
        overview={overview}
        error={error}
        actions={actions}
      />
    </>
  );
}
