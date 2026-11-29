import {
  TEAM_ROLE_LABELS,
  currentWaveStages,
  type TeamContinueAction,
  type TeamExecution,
  type TerminalGroup,
  type TerminalPreferences,
  type TerminalSession,
} from '@atlas/contracts';
import {
  AlertTriangle,
  CheckCheck,
  CircleAlert,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  SkipForward,
  SquareTerminal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { PROVIDER_NAMES } from '@/context/components/ExecuteTaskDialog';
import {
  PAUSES,
  STAGE_STATUS,
  TEAM_STATUS,
  teamChoices,
} from '@/context/components/TeamExecutions';
import { cn } from '@/lib/utils';
import { TerminalPane, type TerminalContextAction } from '@/terminal/components/TerminalPane';
import {
  isActiveTeam,
  liveTileKeys,
  matchesAgentsFilter,
  memberKey,
  minutesSince,
  teamMembers,
  teamTarget,
  teamTitle,
  type AgentMember,
  type AgentsFilter,
} from '../agent-console';
import type { AgentsOpenTarget } from '../navigation';
import {
  dismissAgentExecution,
  putAgentExecution,
  reloadAgentExecutions,
  reportMemberSeen,
  useAgentExecutions,
} from '../state/agent-executions';

export interface AgentsOpenRequest extends AgentsOpenTarget {
  nonce: number;
}

interface AgentsViewProps {
  /** Project names by id, for the team headers. */
  projectNames: ReadonlyMap<string, string>;
  sessions: readonly TerminalSession[] | null;
  groups: readonly TerminalGroup[] | null;
  /** Null until loaded; tiles stream live only once they are known. */
  preferences: TerminalPreferences | null;
  request: AgentsOpenRequest | null;
  onRequestHandled: () => void;
  /** Shows a terminal in the Terminals view (its tab; the member keeps running). */
  onOpenTerminal: (terminalId: string) => void;
  onOpenGit: (terminalId: string, options?: { commit?: boolean }) => void;
  onOpenPreflight: (terminalId: string) => void;
  onContextAction: (terminalId: string, action: TerminalContextAction) => void;
  onProjectInfo: (projectId: string | null) => void;
}

const FILTERS: { id: AgentsFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'attention', label: 'Needs action' },
  { id: 'running', label: 'Running' },
];

/** Minutes in attention badges are refreshed this often. */
const CLOCK_MS = 30_000;

/** A destructive action waiting for confirmation. */
type Confirmation =
  { kind: 'skip'; member: AgentMember } | { kind: 'cancel'; execution: TeamExecution };

/**
 * The Agents console (SDD-028 C): every active AI team member of every project, as a grid of
 * live terminals. Tiles follow the PTY size and never resize it; only the expanded tile
 * drives it. Leaving the view only detaches the tiles: members keep running in their
 * Terminals tabs, and only Skip and Cancel team stop them, after a confirmation.
 */
export function AgentsView(props: AgentsViewProps) {
  const { request, onRequestHandled } = props;
  const { executions, loading, error } = useAgentExecutions();
  const [filter, setFilter] = useState<AgentsFilter>('all');
  const [focused, setFocused] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [visible, setVisible] = useState<ReadonlySet<string>>(new Set());
  /** The last screen of tiles that stopped streaming, by terminal id. */
  const [screens, setScreens] = useState<ReadonlyMap<string, string>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ executionId: string; message: string } | null>(
    null,
  );
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  const sessionsById = useMemo(
    () => new Map((props.sessions ?? []).map((session) => [session.id, session])),
    [props.sessions],
  );
  const groupNames = useMemo(
    () => new Map((props.groups ?? []).map((group) => [group.id, group.name])),
    [props.groups],
  );

  const teams = useMemo(
    () =>
      executions
        .map((execution) => ({
          execution,
          members: teamMembers(execution).filter((member) => matchesAgentsFilter(member, filter)),
        }))
        .filter((team) => filter === 'all' || team.members.length > 0),
    [executions, filter],
  );
  const allMembers = useMemo(() => teams.flatMap((team) => team.members), [teams]);
  const everyMember = useMemo(() => executions.flatMap(teamMembers), [executions]);
  const needingAction = everyMember.filter((member) => member.needsAction).length;
  // Looked up regardless of the filter: a maximized member that ends stays maximized.
  const expandedMember =
    expanded === null
      ? undefined
      : everyMember.find(
          (member) => memberKey(member.execution.id, member.stageIndex) === expanded,
        );

  // Tiles with a terminal compete for the live slots, in display order.
  const live = useMemo(
    () =>
      expandedMember !== undefined && expanded !== null
        ? new Set([expanded])
        : liveTileKeys({
            order: allMembers
              .filter((member) => member.stage.terminalId !== null)
              .map((member) => memberKey(member.execution.id, member.stageIndex)),
            visible,
            focused,
            expanded: null,
          }),
    [allMembers, visible, focused, expanded, expandedMember],
  );

  const setTileVisible = useCallback((key: string, isVisible: boolean) => {
    setVisible((current) => {
      if (current.has(key) === isVisible) return current;
      const next = new Set(current);
      if (isVisible) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const captureScreen = useCallback((terminalId: string, screen: string) => {
    setScreens((current) => new Map(current).set(terminalId, screen));
  }, []);

  const focusMember = useCallback((member: AgentMember) => {
    setFocused(memberKey(member.execution.id, member.stageIndex));
    reportMemberSeen(member.execution, member.stageIndex);
  }, []);

  // A notification or "Open in Agents" names a team member: show it focused. Resolved while
  // rendering once the teams are loaded; the side effects (scrolling, reporting it as seen,
  // clearing the request) run in the effect below.
  const [handledNonce, setHandledNonce] = useState<number | null>(null);
  const [reveal, setReveal] = useState<{ selector: string; member: AgentMember | null } | null>(
    null,
  );
  if (request !== null && !loading && request.nonce !== handledNonce) {
    setHandledNonce(request.nonce);
    setNotice(null);
    if (request.teamExecutionId !== undefined || request.taskId !== undefined) {
      const execution =
        request.teamExecutionId !== undefined
          ? executions.find((item) => item.id === request.teamExecutionId)
          : executions
              .filter((item) => item.taskId === request.taskId)
              .sort((a, b) => b.approvedAt.localeCompare(a.approvedAt))[0];
      if (execution === undefined) {
        setNotice('That team is no longer listed here. Showing every agent.');
      } else {
        const shown = teamMembers(execution);
        const member =
          shown.find((item) => item.stageIndex === request.stageIndex) ??
          shown.find((item) => item.needsAction) ??
          shown[0] ??
          null;
        setFilter('all');
        setExpanded(null);
        if (member !== null) setFocused(memberKey(execution.id, member.stageIndex));
        setReveal({
          selector:
            member !== null
              ? `[data-member-key="${memberKey(execution.id, member.stageIndex)}"]`
              : `[data-team-id="${execution.id}"]`,
          member,
        });
      }
    }
  }
  useEffect(() => {
    if (handledNonce !== null) onRequestHandled();
  }, [handledNonce, onRequestHandled]);
  useEffect(() => {
    if (reveal === null) return;
    if (reveal.member !== null) reportMemberSeen(reveal.member.execution, reveal.member.stageIndex);
    const frame = requestAnimationFrame(() =>
      scrollRef.current?.querySelector(reveal.selector)?.scrollIntoView({ block: 'nearest' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [reveal]);

  // Escape leaves the expanded tile, unless typed into the terminal (CLIs use it).
  useEffect(() => {
    if (expanded === null || confirmation !== null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('.terminal-host')) return;
      setExpanded(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded, confirmation]);

  async function act(executionId: string, key: string, run: () => Promise<TeamExecution>) {
    setBusy(key);
    setActionError(null);
    try {
      putAgentExecution(await run());
    } catch (caught) {
      setActionError({ executionId, message: errorMessage(caught) });
    } finally {
      setBusy(null);
    }
  }

  const continueTeam = (
    execution: TeamExecution,
    action: TeamContinueAction,
    stageIndex?: number,
  ) =>
    act(execution.id, `${execution.id}:${action}:${stageIndex ?? 'team'}`, () =>
      unwrap(
        api().ai.continueTeamExecution(teamTarget(execution), execution.id, action, stageIndex),
      ),
    );

  const tileProps = (member: AgentMember) => {
    const key = memberKey(member.execution.id, member.stageIndex);
    return {
      member,
      memberKey: key,
      session:
        member.stage.terminalId === null ? undefined : sessionsById.get(member.stage.terminalId),
      projectName: projectLabel(member.execution, props.projectNames),
      preferences: props.preferences,
      live: live.has(key),
      focused: focused === key,
      expanded: expanded === key,
      screen: member.stage.terminalId === null ? undefined : screens.get(member.stage.terminalId),
      now,
      busy: busy !== null,
      onFocus: () => focusMember(member),
      onToggleExpanded: () => {
        if (expanded === key) {
          setExpanded(null);
          return;
        }
        focusMember(member);
        setExpanded(key);
      },
      onVisibility: setTileVisible,
      onCapture: captureScreen,
      onRetry: () => void continueTeam(member.execution, 'retry', member.stageIndex),
      onSkip: () =>
        member.stage.status === 'RUNNING'
          ? setConfirmation({ kind: 'skip', member })
          : void continueTeam(member.execution, 'skip', member.stageIndex),
      onAccept: () => void continueTeam(member.execution, 'next', member.stageIndex),
      paneActions: props,
    };
  };

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="agents-view">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold">Agents</h1>
          <p
            className="text-muted-foreground text-xs"
            aria-live="polite"
            data-testid="agents-summary"
          >
            {executions.length} {executions.length === 1 ? 'team' : 'teams'} ·{' '}
            {needingAction === 0
              ? 'no member needs action'
              : `${needingAction} ${needingAction === 1 ? 'member needs' : 'members need'} action`}
          </p>
        </div>
        {expandedMember ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setExpanded(null)}
            data-testid="agents-back-to-grid"
          >
            <Minimize2 />
            Back to grid
          </Button>
        ) : (
          <div
            className="flex flex-wrap gap-1"
            role="group"
            aria-label="Show members"
            data-testid="agents-filters"
          >
            {FILTERS.map((item) => (
              <Button
                key={item.id}
                size="sm"
                variant={filter === item.id ? 'secondary' : 'ghost'}
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
                data-testid={`agents-filter-${item.id}`}
              >
                {item.label}
              </Button>
            ))}
          </div>
        )}
      </header>

      {notice && (
        <div className="px-4 pt-3">
          <Alert role="status" data-testid="agents-notice">
            <AlertDescription className="flex items-center gap-2">
              <span className="flex-1">{notice}</span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Dismiss message"
                onClick={() => setNotice(null)}
              >
                <X />
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      )}

      {expandedMember ? (
        <div className="flex min-h-0 flex-1 flex-col p-2 sm:p-3" data-testid="agents-expanded">
          <AgentTile key={expanded} {...tileProps(expandedMember)} />
          <p className="text-muted-foreground pt-1 text-center text-xs">
            Press Escape outside the terminal, or Back to grid, to see every agent.
          </p>
        </div>
      ) : (
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-4">
          {loading && executions.length === 0 ? (
            <p className="text-muted-foreground flex items-center gap-2 p-4 text-sm" role="status">
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              Loading teams…
            </p>
          ) : error && executions.length === 0 ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span className="flex-1">Could not load the teams: {error}</span>
                <Button size="sm" variant="outline" onClick={() => void reloadAgentExecutions()}>
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          ) : executions.length === 0 ? (
            <div
              className="text-muted-foreground flex flex-col items-center gap-1 p-8 text-center text-sm"
              data-testid="agents-empty"
            >
              <p>No AI team is running.</p>
              <p className="text-xs">
                Teams started from AI Team or from a task appear here, from every project.
              </p>
            </div>
          ) : teams.length === 0 ? (
            <p className="text-muted-foreground p-8 text-center text-sm" data-testid="agents-none">
              No member matches this filter.
            </p>
          ) : (
            <div className="flex flex-col gap-6">
              {teams.map(({ execution, members }) => (
                <TeamSection
                  key={execution.id}
                  execution={execution}
                  title={teamTitle(
                    execution.terminalGroupId === null
                      ? null
                      : groupNames.get(execution.terminalGroupId),
                  )}
                  projectName={projectLabel(execution, props.projectNames)}
                  busy={busy !== null}
                  error={actionError?.executionId === execution.id ? actionError.message : null}
                  onDismissError={() => setActionError(null)}
                  onChoice={(action) => void continueTeam(execution, action)}
                  onCancel={() => setConfirmation({ kind: 'cancel', execution })}
                  onReview={() =>
                    void act(execution.id, `${execution.id}:review`, () =>
                      unwrap(api().ai.reviewTeamExecution(teamTarget(execution), execution.id)),
                    )
                  }
                  onDismiss={() => dismissAgentExecution(execution.id)}
                  onOpenTerminal={props.onOpenTerminal}
                >
                  {members.length === 0 ? (
                    <p className="text-muted-foreground text-xs">No member has a terminal yet.</p>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 min-[900px]:grid-cols-2 min-[1600px]:grid-cols-3">
                      {members.map((member) => (
                        <AgentTile
                          key={memberKey(member.execution.id, member.stageIndex)}
                          {...tileProps(member)}
                        />
                      ))}
                    </div>
                  )}
                </TeamSection>
              ))}
            </div>
          )}
        </div>
      )}

      {confirmation && (
        <AlertDialog open onOpenChange={(open) => !open && setConfirmation(null)}>
          <AlertDialogContent data-testid="agents-confirm">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirmation.kind === 'skip'
                  ? `Stop and skip the ${TEAM_ROLE_LABELS[confirmation.member.stage.role]}?`
                  : 'Cancel the whole team?'}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirmation.kind === 'skip'
                  ? 'The member is still working. ATLAS interrupts it (Ctrl+C) and the team goes on without its result. Its terminal stays open in Terminals.'
                  : 'Every running member is interrupted (Ctrl+C) and the members that did not start are cancelled. Their terminals stay open in Terminals.'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep working</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive hover:bg-destructive/90 text-white"
                data-testid="agents-confirm-action"
                onClick={() => {
                  const chosen = confirmation;
                  setConfirmation(null);
                  if (chosen.kind === 'skip') {
                    void continueTeam(chosen.member.execution, 'skip', chosen.member.stageIndex);
                  } else {
                    void act(chosen.execution.id, `${chosen.execution.id}:cancel`, () =>
                      unwrap(
                        api().ai.cancelTeamExecution(
                          teamTarget(chosen.execution),
                          chosen.execution.id,
                        ),
                      ),
                    );
                  }
                }}
              >
                {confirmation.kind === 'skip' ? 'Stop and skip' : 'Cancel team'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </main>
  );
}

function projectLabel(execution: TeamExecution, names: ReadonlyMap<string, string>): string {
  if (execution.projectId !== null) return names.get(execution.projectId) ?? 'Project';
  const path = execution.workspacePath ?? '';
  return path.slice(path.lastIndexOf('/') + 1) || 'Workspace';
}

/** The terminal "Open in Terminals" shows for a team: a member of the current wave first. */
function teamTerminal(execution: TeamExecution): string | null {
  for (const index of currentWaveStages(execution)) {
    const terminalId = execution.stages[index]?.terminalId ?? null;
    if (terminalId !== null) return terminalId;
  }
  return (
    [...execution.stages].reverse().find((stage) => stage.terminalId !== null)?.terminalId ?? null
  );
}

interface TeamSectionProps {
  execution: TeamExecution;
  title: string;
  projectName: string;
  busy: boolean;
  error: string | null;
  onDismissError: () => void;
  onChoice: (action: TeamContinueAction) => void;
  onCancel: () => void;
  onReview: () => void;
  onDismiss: () => void;
  onOpenTerminal: (terminalId: string) => void;
  children: ReactNode;
}

function TeamSection({
  execution,
  title,
  projectName,
  busy,
  error,
  onDismissError,
  onChoice,
  onCancel,
  onReview,
  onDismiss,
  onOpenTerminal,
  children,
}: TeamSectionProps) {
  const active = isActiveTeam(execution);
  const terminalId = teamTerminal(execution);
  const headingId = `agents-team-${execution.id}`;
  return (
    <section
      className="flex min-w-0 flex-col gap-2"
      aria-labelledby={headingId}
      data-testid="agents-team"
      data-team-id={execution.id}
      data-status={execution.status}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="truncate text-sm font-semibold" title={title}>
            {title}
          </h2>
          <p className="text-muted-foreground flex flex-wrap gap-x-2 text-xs">
            <span>{projectName}</span>
            {execution.worktree && (
              <span className="font-mono break-all">⎇ {execution.worktree.branch}</span>
            )}
            <span data-testid="agents-team-status">
              {TEAM_STATUS[execution.status]}
              {execution.reviewedAt ? ' · reviewed' : ''}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {teamChoices(execution).map((choice) => (
            <Button
              key={choice.action}
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => onChoice(choice.action)}
              data-testid={`agents-team-${choice.action}`}
            >
              {choice.label}
            </Button>
          ))}
          {terminalId !== null && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => onOpenTerminal(terminalId)}
              data-testid="agents-team-terminals"
            >
              <SquareTerminal />
              Open in Terminals
            </Button>
          )}
          {active && (
            <Button
              size="xs"
              variant="ghost"
              className="text-destructive"
              disabled={busy}
              onClick={onCancel}
              data-testid="agents-team-cancel"
            >
              Cancel team
            </Button>
          )}
          {!active && execution.reviewedAt === null && execution.status !== 'CANCELLED' && (
            <Button size="xs" disabled={busy} onClick={onReview} data-testid="agents-team-review">
              <CheckCheck />
              Mark reviewed
            </Button>
          )}
          {!active && (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Remove ${title} from the console`}
              title="Remove from the console"
              onClick={onDismiss}
              data-testid="agents-team-dismiss"
            >
              <X />
            </Button>
          )}
        </div>
      </div>
      {execution.status === 'PAUSED' && execution.pause && (
        <p className="text-warning text-xs" role="status" data-testid="agents-team-pause">
          {PAUSES[execution.pause]}
          {execution.pauseDetail ? ` ${execution.pauseDetail}` : ''}
        </p>
      )}
      {error && (
        <p className="text-destructive flex items-center gap-1 text-xs" role="alert">
          <span className="flex-1">{error}</span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Dismiss error"
            onClick={onDismissError}
          >
            <X />
          </Button>
        </p>
      )}
      {children}
    </section>
  );
}

const UNSUCCESSFUL = ['FAILED', 'UNTRACKED', 'INTERRUPTED'];

interface AgentTileProps {
  member: AgentMember;
  memberKey: string;
  session: TerminalSession | undefined;
  projectName: string;
  preferences: TerminalPreferences | null;
  live: boolean;
  focused: boolean;
  expanded: boolean;
  screen: string | undefined;
  now: number;
  busy: boolean;
  onFocus: () => void;
  onToggleExpanded: () => void;
  onVisibility: (key: string, visible: boolean) => void;
  onCapture: (terminalId: string, screen: string) => void;
  onRetry: () => void;
  onSkip: () => void;
  onAccept: () => void;
  paneActions: Pick<
    AgentsViewProps,
    'onOpenTerminal' | 'onOpenGit' | 'onOpenPreflight' | 'onContextAction' | 'onProjectInfo'
  >;
}

function AgentTile({
  member,
  memberKey: key,
  session,
  projectName,
  preferences,
  live,
  focused,
  expanded,
  screen,
  now,
  busy,
  onFocus,
  onToggleExpanded,
  onVisibility,
  onCapture,
  onRetry,
  onSkip,
  onAccept,
  paneActions,
}: AgentTileProps) {
  const { execution, stage, stageIndex, current } = member;
  const ref = useRef<HTMLElement>(null);
  const role = TEAM_ROLE_LABELS[stage.role];
  const teamWorking = execution.status === 'RUNNING' || execution.status === 'PAUSED';
  const canAct = current && teamWorking;
  const unsuccessful = UNSUCCESSFUL.includes(stage.status);
  const attention = stage.attention ?? null;
  const terminalId = stage.terminalId;

  // Tiles out of the scrolled area stop streaming (SDD-028 flow control).
  useEffect(() => {
    const element = ref.current;
    if (element === null || typeof IntersectionObserver === 'undefined') {
      onVisibility(key, true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => onVisibility(key, entry?.isIntersecting ?? false),
      { threshold: 0 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      onVisibility(key, false);
    };
  }, [key, onVisibility]);

  const capture = useCallback(
    (text: string) => {
      if (terminalId !== null) onCapture(terminalId, text);
    },
    [terminalId, onCapture],
  );

  return (
    <article
      ref={ref}
      className={cn(
        'bg-card flex min-w-0 flex-col overflow-hidden rounded-lg border',
        expanded ? 'min-h-0 flex-1' : 'h-80 sm:h-96',
        member.needsAction && 'border-warning ring-warning/40 ring-1',
        focused && !member.needsAction && 'border-sidebar-primary/70',
      )}
      aria-label={`${role}, ${STAGE_STATUS[stage.status]}`}
      data-testid="agents-tile"
      data-member-key={key}
      data-stage-index={stageIndex}
      data-status={stage.status}
      data-needs-action={member.needsAction ? 'true' : 'false'}
      data-live={live ? 'true' : 'false'}
      // The member bar's buttons keep the keyboard focus: only the body focuses the member
      // (which moves the focus into its terminal).
      onMouseDown={(event) => {
        if (!isInMemberBar(event.target)) onFocus();
      }}
      onFocus={(event) => {
        if (!isInMemberBar(event.target)) onFocus();
      }}
    >
      <header
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1.5 text-xs"
        data-member-bar
      >
        <span className="min-w-0 truncate font-medium" title={role}>
          {stageIndex + 1}. {role}
        </span>
        <span className="text-muted-foreground hidden truncate sm:inline">
          {PROVIDER_NAMES[stage.provider]} · {stage.profileName ?? 'default account'}
        </span>
        <span className="bg-accent rounded px-1.5 py-0.5" data-testid="agents-tile-status">
          {STAGE_STATUS[stage.status]}
          {stage.exitCode !== null && stage.status === 'FAILED' ? ` (exit ${stage.exitCode})` : ''}
          {stage.acceptedAt ? ' · taken as finished' : ''}
        </span>
        {stage.wave != null && (
          <span className="text-muted-foreground" data-testid="agents-tile-wave">
            Wave {stage.wave}
          </span>
        )}
        {member.needsAction && (
          <span
            className="text-warning bg-warning/10 flex items-center gap-1 rounded px-1.5 py-0.5 font-medium"
            data-testid="agents-tile-attention"
          >
            <CircleAlert className="size-3" aria-hidden />
            {attention === null
              ? 'Needs a decision'
              : attention.reason === 'quiet'
                ? `Quiet for ${minutesSince(attention.since, now)} min`
                : `Not opened for ${minutesSince(attention.since, now)} min`}
          </span>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-0.5">
          {canAct && unsuccessful && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={onRetry}
              data-testid="agents-tile-retry"
            >
              <RotateCcw />
              Retry
            </Button>
          )}
          {canAct && stage.status === 'UNTRACKED' && !stage.acceptedAt && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={onAccept}
              data-testid="agents-tile-accept"
            >
              <CheckCheck />
              Taken as finished
            </Button>
          )}
          {canAct && stage.status !== 'SUCCEEDED' && stage.status !== 'SKIPPED' && (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={onSkip}
              data-testid="agents-tile-skip"
            >
              <SkipForward />
              Skip
            </Button>
          )}
          {terminalId !== null && (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Open the ${role} in Terminals`}
              title="Open in Terminals"
              onClick={() => paneActions.onOpenTerminal(terminalId)}
              data-testid="agents-tile-terminals"
            >
              <SquareTerminal />
            </Button>
          )}
          {terminalId !== null && session !== undefined && (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={expanded ? `Back to the grid` : `Maximize the ${role}`}
              aria-pressed={expanded}
              title={expanded ? 'Back to grid' : 'Maximize'}
              onClick={onToggleExpanded}
              data-testid="agents-tile-expand"
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </Button>
          )}
        </span>
      </header>
      {stage.launchError && (
        <p
          className="text-destructive flex items-center gap-1 border-b px-2 py-1 text-xs"
          role="status"
        >
          <AlertTriangle className="size-3 shrink-0" aria-hidden />
          {stage.launchError}
        </p>
      )}
      <div className="min-h-0 flex-1">
        {terminalId === null ? (
          <p className="text-muted-foreground flex h-full items-center justify-center p-4 text-center text-xs">
            {stage.status === 'PENDING'
              ? 'Waiting to start with its wave.'
              : 'This member has no terminal.'}
          </p>
        ) : session === undefined ? (
          <p className="text-muted-foreground flex h-full items-center justify-center p-4 text-center text-xs">
            The terminal of this member was closed.
          </p>
        ) : live && preferences !== null ? (
          <TerminalPane
            paneId={`agents-${key}`}
            session={session}
            projectName={projectName}
            preferences={preferences}
            active={focused}
            onlyPane
            onFocus={onFocus}
            onHide={() => undefined}
            // Restarting or closing happens in Terminals, with its own confirmation.
            onRestart={() => paneActions.onOpenTerminal(session.id)}
            onCloseTab={() => paneActions.onOpenTerminal(session.id)}
            onProjectInfo={() => paneActions.onProjectInfo(session.projectId)}
            onOpenGit={() => paneActions.onOpenGit(session.id)}
            onCommit={() => paneActions.onOpenGit(session.id, { commit: true })}
            projectAvailable
            canSplit={false}
            onOpenPreflight={() => paneActions.onOpenPreflight(session.id)}
            onContextAction={(action) => paneActions.onContextAction(session.id, action)}
            registerHandle={noHandle}
            sizing={expanded ? 'drive' : 'follow'}
            onScreenCapture={capture}
          />
        ) : (
          <button
            type="button"
            className="bg-terminal text-muted-foreground hover:text-foreground focus-visible:ring-ring relative block h-full w-full overflow-hidden text-left outline-none focus-visible:ring-2"
            onClick={onFocus}
            aria-label={`Show the ${role} live`}
            data-testid="agents-tile-static"
          >
            <pre className="h-full overflow-hidden p-2 font-mono text-[10px] leading-tight whitespace-pre">
              {screen ?? ''}
            </pre>
            <span className="bg-background/80 absolute right-2 bottom-2 rounded px-1.5 py-0.5 text-[11px]">
              Paused preview · click to show live
            </span>
          </button>
        )}
      </div>
    </article>
  );
}

function isInMemberBar(target: EventTarget): boolean {
  return target instanceof Element && target.closest('[data-member-bar]') !== null;
}

function noHandle(): void {
  // Console tiles are not driven by Terminals commands (focus, clear, search shortcuts).
}
