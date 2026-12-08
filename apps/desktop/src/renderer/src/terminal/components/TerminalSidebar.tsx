import {
  UNGROUPED_WORKSPACE,
  hasPendingReview,
  isFinalTerminalStatus,
  type TerminalGroup,
  type TerminalSession,
} from '@atlas/contracts';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Info,
  Inbox,
  MoreHorizontal,
} from 'lucide-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { ProjectDetails } from '@/types';
import { ProjectPickerDialog } from '@/components/project-picker/ProjectPicker';
import { projectPickerItems } from '@/components/project-picker/picker-items';
import { ProjectNavigationButtons } from './ProjectNavigationButtons';
import { TerminalStatusDot } from './TerminalStatusDot';
import { markTerminalReviewed, useTerminalActivity } from '../state/terminal-activity';

const DRAG_TYPE = 'application/x-atlas-terminal';
/** Position meaning "at the end"; the Engine clamps it to the group size. */
const END_POSITION = 10_000;

export interface TerminalSidebarActions {
  onSelectWorkspace: (key: string) => void;
  onSelectTerminal: (session: TerminalSession) => void;
  onCreateGroup: () => void;
  onRenameGroup: (group: TerminalGroup) => void;
  onDeleteGroup: (group: TerminalGroup) => void;
  onToggleGroup: (group: TerminalGroup) => void;
  onMoveGroup: (group: TerminalGroup, position: number) => void;
  onRenameTerminal: (session: TerminalSession) => void;
  onRestoreName: (session: TerminalSession) => void;
  onMoveTerminal: (session: TerminalSession, groupId: string | null, position: number) => void;
  onAssociate: (session: TerminalSession, projectId: string | null) => void;
  onCloseTerminal: (session: TerminalSession) => void;
  onProjectInfo: (projectId: string) => void;
  /** Opens the project command palette (PLAN-052). */
  onSearchProjects: () => void;
  /** Opens the Projects drawer (PLAN-052). */
  onShowProjects: () => void;
}

interface TerminalSidebarProps extends TerminalSidebarActions {
  groups: TerminalGroup[];
  /** All terminals, any project. */
  sessions: TerminalSession[];
  /** Registered projects; only used to name and associate terminals, never listed here. */
  projects: ProjectDetails[];
  activeWorkspace: string;
}

/** Members of a group (or the ungrouped terminals) in display order. */
/** Picker value of "No project": never a project id. */
const NO_PROJECT = '';

export function membersOf(sessions: TerminalSession[], groupId: string | null): TerminalSession[] {
  return sessions
    .filter((session) => session.groupId === groupId)
    .sort((a, b) => a.groupPosition - b.groupPosition || a.createdAt.localeCompare(b.createdAt));
}

/**
 * Terminal groups (collapsible) and ungrouped terminals: only what is open, so sharing the
 * screen does not show every registered project (PLAN-052). Projects are reached from the
 * palette and the drawer. Terminals move by drag and drop or, equivalently, their menus.
 */
export function TerminalSidebar(props: TerminalSidebarProps) {
  const { groups, sessions, projects, activeWorkspace } = props;
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const ungrouped = membersOf(sessions, null);

  const dropHandlers = (target: string, groupId: string | null, position: () => number) => ({
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setDropTarget(target);
    },
    onDragLeave: () => setDropTarget((current) => (current === target ? null : current)),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setDropTarget(null);
      const session = sessions.find((item) => item.id === event.dataTransfer.getData(DRAG_TYPE));
      if (session) props.onMoveTerminal(session, groupId, position());
    },
  });

  const terminalRows = (members: TerminalSession[], groupId: string | null) => (
    <ul className="flex flex-col" aria-label="Terminals">
      {members.map((session, index) => (
        <TerminalRow
          key={session.id}
          session={session}
          index={index}
          count={members.length}
          groupId={groupId}
          groups={groups}
          projects={projects}
          dropActive={dropTarget === `terminal:${session.id}`}
          dropHandlers={dropHandlers(`terminal:${session.id}`, groupId, () => index)}
          actions={props}
        />
      ))}
    </ul>
  );

  return (
    <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto" aria-label="Terminal groups">
      <div className="flex items-center justify-between px-3 pt-3 pb-1">
        <h2 className="text-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
          Terminal groups
        </h2>
        <span className="flex items-center gap-0.5">
          <ProjectNavigationButtons
            onSearch={props.onSearchProjects}
            onShowDrawer={props.onShowProjects}
          />
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="New group"
            title="New group"
            onClick={props.onCreateGroup}
          >
            <FolderPlus />
          </Button>
        </span>
      </div>

      <ul className="flex flex-col gap-0.5 px-1.5">
        {groups.map((group, index) => {
          const members = membersOf(sessions, group.id);
          const running = members.filter((s) => !isFinalTerminalStatus(s.status)).length;
          return (
            <li key={group.id} data-testid="terminal-group" data-group-id={group.id}>
              <WorkspaceHeader
                active={activeWorkspace === group.id}
                dropActive={dropTarget === `group:${group.id}`}
                {...dropHandlers(`group:${group.id}`, group.id, () => members.length)}
                expanded={!group.collapsed}
                onToggle={() => props.onToggleGroup(group)}
                onSelect={() => props.onSelectWorkspace(group.id)}
                icon={<Folder className="size-3.5 shrink-0" aria-hidden="true" />}
                label={group.name}
                count={running}
                menu={
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Actions for group ${group.name}`}
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => props.onRenameGroup(group)}>
                        Rename…
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={index === 0}
                        onSelect={() => props.onMoveGroup(group, index - 1)}
                      >
                        Move up
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={index === groups.length - 1}
                        onSelect={() => props.onMoveGroup(group, index + 1)}
                      >
                        Move down
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => props.onDeleteGroup(group)}
                      >
                        Delete group…
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                }
              />
              {!group.collapsed &&
                (members.length > 0 ? (
                  terminalRows(members, group.id)
                ) : (
                  <p className="text-muted-foreground py-1 pl-9 text-xs">Drop terminals here</p>
                ))}
            </li>
          );
        })}

        <li data-testid="terminal-group-ungrouped">
          <WorkspaceHeader
            active={activeWorkspace === UNGROUPED_WORKSPACE}
            dropActive={dropTarget === 'ungrouped'}
            {...dropHandlers('ungrouped', null, () => ungrouped.length)}
            onSelect={() => props.onSelectWorkspace(UNGROUPED_WORKSPACE)}
            icon={<Inbox className="size-3.5 shrink-0" aria-hidden="true" />}
            label="Ungrouped"
            count={ungrouped.filter((s) => !isFinalTerminalStatus(s.status)).length}
          />
          {terminalRows(ungrouped, null)}
        </li>
      </ul>
    </nav>
  );
}

interface WorkspaceHeaderProps {
  active: boolean;
  dropActive: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  onSelect: () => void;
  icon: ReactNode;
  label: string;
  count: number;
  menu?: ReactNode;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent) => void;
}

function WorkspaceHeader(props: WorkspaceHeaderProps) {
  return (
    <div
      className={cn(
        'flex h-8 items-center gap-0.5 rounded-md pr-1',
        props.active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
        props.dropActive && 'ring-sidebar-primary ring-2',
      )}
      onDragOver={props.onDragOver}
      onDragLeave={props.onDragLeave}
      onDrop={props.onDrop}
    >
      {props.onToggle ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={props.expanded ? `Collapse ${props.label}` : `Expand ${props.label}`}
          aria-expanded={props.expanded}
          onClick={props.onToggle}
        >
          {props.expanded ? <ChevronDown /> : <ChevronRight />}
        </Button>
      ) : (
        <span className="w-6" aria-hidden="true" />
      )}
      <button
        type="button"
        className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        aria-current={props.active ? 'true' : undefined}
        onClick={props.onSelect}
        data-testid="workspace-button"
      >
        {props.icon}
        <span className="truncate">{props.label}</span>
        {props.count > 0 && (
          <span
            className="text-muted-foreground ml-auto text-xs tabular-nums"
            aria-label={`${props.count} running`}
          >
            {props.count}
          </span>
        )}
      </button>
      {props.menu}
    </div>
  );
}

interface TerminalRowProps {
  session: TerminalSession;
  index: number;
  count: number;
  groupId: string | null;
  groups: TerminalGroup[];
  projects: ProjectDetails[];
  dropActive: boolean;
  dropHandlers: Pick<WorkspaceHeaderProps, 'onDragOver' | 'onDragLeave' | 'onDrop'>;
  actions: TerminalSidebarActions;
}

function TerminalRow({
  session,
  index,
  count,
  groupId,
  groups,
  projects,
  dropActive,
  dropHandlers,
  actions,
}: TerminalRowProps) {
  const associated = projects.find((item) => item.project.id === session.projectId)?.project.name;
  // Shown next to the name unless it would repeat it.
  const projectName = associated !== session.title ? associated : undefined;
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  return (
    <li
      className={cn(
        'group/terminal flex h-7 items-center rounded-md pl-6 hover:bg-accent/50',
        dropActive && 'ring-sidebar-primary ring-2',
      )}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, session.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
      {...dropHandlers}
      data-testid="sidebar-terminal"
      data-session-id={session.id}
    >
      <button
        type="button"
        className="flex h-full min-w-0 flex-1 items-center gap-2 px-1.5 text-left text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => actions.onSelectTerminal(session)}
        title={projectName ? `${session.title} · ${projectName}` : session.title}
      >
        <TerminalStatusDot session={session} />
        <span className="truncate">{session.title}</span>
        {projectName && (
          <span className="text-muted-foreground hidden truncate xl:inline">{projectName}</span>
        )}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            className="mr-1 opacity-60 group-hover/terminal:opacity-100 focus-visible:opacity-100"
            aria-label={`Actions for ${session.title}`}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56" data-testid="terminal-actions">
          <DropdownMenuItem onSelect={() => actions.onRenameTerminal(session)}>
            Rename…
          </DropdownMenuItem>
          <MarkReviewedItem sessionId={session.id} />
          <DropdownMenuItem
            disabled={session.customTitle === null}
            onSelect={() => actions.onRestoreName(session)}
          >
            Restore automatic name
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Move to group</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {groups.map((group) => (
                <DropdownMenuItem
                  key={group.id}
                  disabled={group.id === groupId}
                  onSelect={() => actions.onMoveTerminal(session, group.id, END_POSITION)}
                >
                  {group.name}
                </DropdownMenuItem>
              ))}
              {groups.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem
                disabled={groupId === null}
                onSelect={() => actions.onMoveTerminal(session, null, END_POSITION)}
              >
                Ungrouped
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem
            disabled={index === 0}
            onSelect={() => actions.onMoveTerminal(session, groupId, index - 1)}
          >
            Move up
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={index === count - 1}
            onSelect={() => actions.onMoveTerminal(session, groupId, index + 1)}
          >
            Move down
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setProjectPickerOpen(true)}>Project…</DropdownMenuItem>
          {session.projectId && (
            <DropdownMenuItem onSelect={() => actions.onProjectInfo(session.projectId!)}>
              <Info />
              Project details
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => actions.onCloseTerminal(session)}>
            {isFinalTerminalStatus(session.status) ? 'Close' : 'Terminate…'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ProjectPickerDialog
        open={projectPickerOpen}
        onOpenChange={setProjectPickerOpen}
        items={[
          {
            value: NO_PROJECT,
            label: 'No project (standalone)',
            pinned: true,
            icon: 'none',
          },
          ...projectPickerItems(projects),
        ]}
        title={`Project of ${session.title}`}
        currentValue={session.projectId ?? NO_PROJECT}
        testId="terminal-project-picker"
        onChoose={(value) => {
          const projectId = value === NO_PROJECT ? null : value;
          if (projectId !== session.projectId) actions.onAssociate(session, projectId);
        }}
      />
    </li>
  );
}

/** "Mark as reviewed" for the terminal's finished results (SDD-023 Task A02). */
function MarkReviewedItem({ sessionId }: { sessionId: string }) {
  const pending = hasPendingReview(useTerminalActivity(sessionId));
  return (
    <DropdownMenuItem
      disabled={!pending}
      onSelect={() => void markTerminalReviewed(sessionId).catch(() => undefined)}
    >
      Mark as reviewed
    </DropdownMenuItem>
  );
}
