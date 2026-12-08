import { ArrowLeft } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { PaletteStep, type PaletteOption } from '@/components/command-palette/PaletteStep';
import { useProjectActions, type ProjectActionEntry } from '@/components/useProjectActions';
import { Button } from '@/components/ui/button';
import type { ProjectNavigationActions } from '@/terminal/components/ProjectsDrawer';
import { filterByName } from '@/terminal/state/project-navigation';
import type { ProjectDetails } from '@/types';

interface ProjectActionStepProps extends ProjectNavigationActions {
  autoFocus: boolean;
  item: ProjectDetails;
  /** Actions of the surface listed before the project's own, such as "Show terminals". */
  extraEntries?: readonly ProjectActionEntry[];
  /** Shown above the actions, such as an error of the project selection. */
  banner?: ReactNode;
  onBack: () => void;
  onClose: () => void;
  onRunAfterClose: (action: () => void) => void;
}

/**
 * The actions of a chosen project (PLAN-052): the second step of the command palette and of
 * the project switcher (PLAN-085). Backspace in an empty search goes back to the projects.
 */
export function ProjectActionStep({
  autoFocus,
  item,
  extraEntries = [],
  banner,
  onBack,
  onClose,
  onRunAfterClose,
  onOpenTerminal,
  onRunQuickCommand,
  onProjectInfo,
}: ProjectActionStepProps) {
  const { id, name } = item.project;
  const [query, setQuery] = useState('');
  const actions = useProjectActions(id, {
    available: item.availability.status === 'available',
    onOpenTerminal: () => onOpenTerminal(id),
    onProjectInfo: () => onProjectInfo(id),
    onRunCommand: (commandId) => onRunQuickCommand(id, commandId),
  });
  const { load } = actions;
  // Read when the project is chosen, so its quick commands are never outdated.
  useEffect(() => load(), [load]);

  const options = filterByName(
    [...extraEntries, ...actions.entries],
    query,
    (entry) => entry.label,
  ).map((entry): PaletteOption => ({
    key: entry.key,
    label: entry.label,
    ...(entry.detail === undefined ? {} : { detail: entry.detail }),
    icon: entry.icon,
    spinning: entry.spinning ?? false,
    disabled: entry.disabled,
    testId: entry.testId,
    onSelect: () => (entry.mode === 'close' ? onRunAfterClose(entry.run) : entry.run()),
  }));

  return (
    <PaletteStep
      autoFocus={autoFocus}
      query={query}
      onQueryChange={setQuery}
      placeholder={`Search actions for ${name}…`}
      sections={[{ label: name, options }]}
      empty={`No action matches “${query.trim()}”.`}
      onBackspaceEmpty={onBack}
      banner={banner}
      leading={
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Back to projects"
          title="Back to projects (Esc)"
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
      }
      footer={
        <>
          {!actions.loaded && actions.error === null && (
            <p className="text-muted-foreground px-4 pb-3 text-xs" role="status">
              Loading quick commands…
            </p>
          )}
          {actions.error && (
            <p className="text-destructive px-4 pb-3 text-xs" role="alert">
              {actions.error}
            </p>
          )}
        </>
      }
      onClose={onClose}
    />
  );
}
