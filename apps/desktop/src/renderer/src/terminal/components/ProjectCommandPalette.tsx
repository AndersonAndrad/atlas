import { useRef, useState } from 'react';
import { PaletteDialog } from '@/components/command-palette/PaletteDialog';
import { ProjectActionStep } from '@/components/project-picker/ProjectActionStep';
import { ProjectPickerStep } from '@/components/project-picker/ProjectPicker';
import { projectPickerItems } from '@/components/project-picker/picker-items';
import type { ProjectDetails } from '@/types';
import { useRestoreFocus } from '@/components/command-palette/useRestoreFocus';
import type { ProjectNavigationActions } from './ProjectsDrawer';

interface ProjectCommandPaletteProps extends ProjectNavigationActions {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: ProjectDetails[];
}

/**
 * Floating search over the registered projects (PLAN-052): choose a project, then one of
 * its actions, with the keyboard or the pointer. Escape (or Backspace in an empty search)
 * goes back from the actions to the projects; Escape on the projects closes it.
 */
export function ProjectCommandPalette({
  open,
  onOpenChange,
  projects,
  ...actions
}: ProjectCommandPaletteProps) {
  const [projectId, setProjectId] = useState<string | null>(null);
  // The first step's field is focused by the dialog itself, after it noted what had the focus
  // (restored on close); a step reached from the other one focuses its own field.
  const [moved, setMoved] = useState(false);
  const goTo = (next: string | null) => {
    setMoved(true);
    setProjectId(next);
  };
  // An action that opens a terminal or a sheet runs once the palette has closed, so the
  // palette does not give the focus back to its trigger after the terminal took it.
  const pending = useRef<(() => void) | null>(null);
  const selected = projects.find((item) => item.project.id === projectId);
  const { rememberFocus, restoreFocus } = useRestoreFocus();

  const setOpen = (next: boolean) => {
    if (!next) {
      setProjectId(null);
      setMoved(false);
    }
    onOpenChange(next);
  };
  const runAfterClose = (action: () => void) => {
    pending.current = action;
    setOpen(false);
  };

  return (
    <PaletteDialog
      open={open}
      onOpenChange={setOpen}
      title={selected ? `Actions for ${selected.project.name}` : 'Search projects'}
      testId="project-palette"
      onEscapeKeyDown={(event) => {
        if (selected === undefined) return;
        event.preventDefault();
        goTo(null);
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
      {selected ? (
        <ProjectActionStep
          key={selected.project.id}
          item={selected}
          autoFocus={moved}
          onBack={() => goTo(null)}
          onClose={() => setOpen(false)}
          onRunAfterClose={runAfterClose}
          {...actions}
        />
      ) : (
        <ProjectPickerStep
          items={projectPickerItems(projects)}
          autoFocus={moved}
          onChoose={goTo}
          onClose={() => setOpen(false)}
        />
      )}
    </PaletteDialog>
  );
}
