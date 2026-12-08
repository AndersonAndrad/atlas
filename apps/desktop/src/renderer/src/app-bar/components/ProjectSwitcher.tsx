import type { TerminalSession } from '@atlas/contracts';
import { ChevronDown, Folder, FolderX, Layers, Plus, TriangleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { PaletteDialog } from '@/components/command-palette/PaletteDialog';
import { ProjectActionStep } from '@/components/project-picker/ProjectActionStep';
import { ProjectPickerStep } from '@/components/project-picker/ProjectPicker';
import type { PickerItem } from '@/components/project-picker/picker-items';
import type { ProjectActionEntry } from '@/components/useProjectActions';
import { Button } from '@/components/ui/button';
import type { useProjects } from '@/hooks/useProjects';
import { cn } from '@/lib/utils';
import { useRestoreFocus } from '@/components/command-palette/useRestoreFocus';
import { latestProjectTerminal, projectTerminals } from '../state/project-toolbar';

interface ProjectSwitcherProps {
  projects: ReturnType<typeof useProjects>;
  /** Every open terminal, to count and show the chosen project's ones. */
  sessions: readonly TerminalSession[];
  /** The terminal group shown in the Terminals view; null elsewhere. */
  groupName: string | null;
  onShowTerminal: (terminalId: string) => void;
  onNewTerminal: (projectId: string) => void;
  onProjectDetails: (projectId: string) => void;
  onRunQuickCommand: (projectId: string, commandId: string) => void;
  onNewProject: () => void;
}

/**
 * The selected project in the upper toolbar (SDD-023 Task A05). Clicking it opens the
 * project picker of the command palette (PLAN-085): choosing a project selects it and
 * shows its actions, as the palette does. Selecting alone opens, closes or moves no
 * terminal and starts no AI provider; the actions run once the window closed, so what
 * they open keeps the keyboard focus.
 */
export function ProjectSwitcher({
  projects,
  sessions,
  groupName,
  onShowTerminal,
  onNewTerminal,
  onProjectDetails,
  onRunQuickCommand,
  onNewProject,
}: ProjectSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(null);
  // The list is focused by the dialog when it opens; when reached back from the actions it
  // focuses its own field, as in the command palette.
  const [returned, setReturned] = useState(false);
  const pending = useRef<(() => void) | null>(null);
  const { rememberFocus, restoreFocus } = useRestoreFocus();
  const items = projects.items ?? [];
  const selected = projects.selected;
  const chosen = items.find((item) => item.project.id === chosenId);

  const setOpenState = (next: boolean) => {
    if (!next) {
      setChosenId(null);
      setReturned(false);
    }
    setOpen(next);
  };
  const runAfterClose = (action: () => void) => {
    pending.current = action;
    setOpenState(false);
  };
  const backToList = () => {
    setReturned(true);
    setChosenId(null);
  };
  const choose = (projectId: string) => {
    setChosenId(projectId);
    if (projectId === projects.selectedId) return;
    projects.clearSelectError();
    void projects.select(projectId);
  };

  const pickerItems = items.map((item): PickerItem => {
    const count = projectTerminals(sessions, item.project.id).length;
    const notes = [
      ...(item.availability.status === 'available' ? [] : ['Folder missing']),
      ...(count > 0 ? [`${count} open terminal${count === 1 ? '' : 's'}`] : []),
    ];
    return {
      value: item.project.id,
      label: item.project.name,
      projectId: item.project.id,
      ...(notes.length > 0 ? { detail: notes.join(' · ') } : {}),
    };
  });

  const selectError = projects.selectError !== null && (
    <p
      className="text-destructive px-4 pt-2 text-xs"
      role="alert"
      data-testid="toolbar-project-select-error"
    >
      The project could not be selected: {projects.selectError}
    </p>
  );
  const listBanner = (
    <>
      {projects.loadError !== null && (
        <div
          className="text-destructive flex items-center gap-2 px-4 pt-2 text-xs"
          role="alert"
          data-testid="toolbar-project-error"
        >
          <span className="min-w-0 flex-1">
            {projects.items === null
              ? 'Projects could not be loaded.'
              : 'Projects could not be refreshed; this list may be outdated.'}
          </span>
          <Button variant="outline" size="xs" onClick={() => void projects.reload()}>
            Retry
          </Button>
        </div>
      )}
      {selectError}
      {projects.items === null && projects.loadError === null && (
        <p className="text-muted-foreground px-4 pt-2 text-xs" role="status">
          Loading projects…
        </p>
      )}
      {projects.items !== null && items.length === 0 && (
        <div className="flex justify-center px-4 pt-4">
          <Button size="xs" onClick={() => runAfterClose(onNewProject)}>
            <Plus />
            New project…
          </Button>
        </div>
      )}
    </>
  );

  const showTerminals = (projectId: string): ProjectActionEntry => {
    const count = projectTerminals(sessions, projectId).length;
    return {
      key: 'show-terminals',
      label: count > 0 ? `Show terminals (${count})` : 'Show terminals',
      ...(count > 0 ? {} : { detail: 'No open terminals.' }),
      icon: Layers,
      disabled: count === 0,
      mode: 'close',
      testId: 'toolbar-project-show-terminals',
      run: () => {
        const terminal = latestProjectTerminal(sessions, projectId);
        if (terminal) onShowTerminal(terminal.id);
      },
    };
  };

  const label = selected?.project.name ?? 'No project';
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 max-w-[45vw] min-w-0 shrink gap-1.5 px-2 sm:max-w-80"
        aria-label={`Project: ${label}${groupName ? `, group ${groupName}` : ''}`}
        title={selected?.project.workspacePath ?? 'Select a project'}
        aria-haspopup="dialog"
        onClick={() => setOpenState(true)}
        data-testid="toolbar-project"
      >
        {selected && selected.availability.status !== 'available' ? (
          <FolderX className="text-destructive" aria-hidden="true" />
        ) : (
          <Folder aria-hidden="true" />
        )}
        <span
          className={cn('truncate', selected === null && 'text-muted-foreground')}
          data-testid="toolbar-project-name"
        >
          {label}
        </span>
        {groupName !== null && (
          <span
            className="text-muted-foreground hidden truncate md:inline"
            data-testid="toolbar-group-name"
          >
            / {groupName}
          </span>
        )}
        {projects.loadError !== null && (
          <TriangleAlert className="text-warning" aria-hidden="true" />
        )}
        <ChevronDown className="text-muted-foreground" aria-hidden="true" />
      </Button>
      <PaletteDialog
        open={open}
        onOpenChange={setOpenState}
        title={chosen ? `Actions for ${chosen.project.name}` : 'Projects'}
        testId="toolbar-project-menu"
        onEscapeKeyDown={(event) => {
          if (chosen === undefined) return;
          event.preventDefault();
          backToList();
        }}
        onOpenAutoFocus={rememberFocus}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const action = pending.current;
          pending.current = null;
          if (action === null) restoreFocus();
          else action();
        }}
      >
        {chosen ? (
          <ProjectActionStep
            key={chosen.project.id}
            item={chosen}
            autoFocus
            extraEntries={[showTerminals(chosen.project.id)]}
            banner={selectError}
            onBack={backToList}
            onClose={() => setOpenState(false)}
            onRunAfterClose={runAfterClose}
            onOpenTerminal={onNewTerminal}
            onProjectInfo={onProjectDetails}
            onRunQuickCommand={onRunQuickCommand}
          />
        ) : (
          <ProjectPickerStep
            items={pickerItems}
            autoFocus={returned}
            currentValue={projects.selectedId}
            emptyList={projects.items === null ? '' : 'No projects registered yet.'}
            optionTestId="toolbar-project-option"
            searchTestId="toolbar-project-search"
            banner={listBanner}
            onChoose={choose}
            onClose={() => setOpenState(false)}
          />
        )}
      </PaletteDialog>
    </>
  );
}
