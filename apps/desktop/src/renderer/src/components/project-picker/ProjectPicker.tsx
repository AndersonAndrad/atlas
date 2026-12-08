import {
  ChevronDown,
  Folder,
  FolderGit2,
  FolderOpen,
  Globe,
  History,
  Layers,
  Ban,
  type LucideIcon,
} from 'lucide-react';
import { createElement, useRef, useState, type ReactNode } from 'react';
import { PaletteDialog } from '@/components/command-palette/PaletteDialog';
import { PaletteStep, type PaletteOption } from '@/components/command-palette/PaletteStep';
import { cn } from '@/lib/utils';
import { useRestoreFocus } from '@/components/command-palette/useRestoreFocus';
import { useRecentProjectIds } from '@/terminal/state/project-navigation';
import { pickerSections, type PickerIcon, type PickerItem } from './picker-items';

const ICONS: Record<PickerIcon, LucideIcon> = {
  folder: Folder,
  'folder-open': FolderOpen,
  repository: FolderGit2,
  all: Layers,
  global: Globe,
  none: Ban,
};

export const pickerIcon = (item: PickerItem | undefined): LucideIcon =>
  ICONS[item?.icon ?? 'folder'];

interface ProjectPickerStepProps {
  items: readonly PickerItem[];
  autoFocus: boolean;
  /** Value marked as current and highlighted when the list opens. */
  currentValue?: string | null;
  placeholder?: string;
  /** Shown when nothing is registered at all. */
  emptyList?: string;
  optionTestId?: string;
  searchTestId?: string;
  banner?: ReactNode;
  onChoose: (value: string) => void;
  onClose: () => void;
}

/** The project list of the command palette (PLAN-052), reused by every picker (PLAN-085). */
export function ProjectPickerStep({
  items,
  autoFocus,
  currentValue = null,
  placeholder = 'Search projects…',
  emptyList = 'No projects registered.',
  optionTestId = 'palette-project',
  searchTestId,
  banner,
  onChoose,
  onClose,
}: ProjectPickerStepProps) {
  const [query, setQuery] = useState('');
  const recentIds = useRecentProjectIds();
  const sections = pickerSections(items, query, recentIds).map((section) => ({
    label: section.label,
    options: section.items.map((item): PaletteOption => ({
      key: item.value,
      label: item.label,
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      icon: section.recent ? History : pickerIcon(item),
      disabled: item.disabled === true,
      current: item.value === currentValue,
      testId: optionTestId,
      onSelect: () => onChoose(item.value),
    })),
  }));

  return (
    <PaletteStep
      autoFocus={autoFocus}
      query={query}
      onQueryChange={setQuery}
      placeholder={placeholder}
      sections={sections}
      empty={items.length === 0 ? emptyList : `No project matches “${query.trim()}”.`}
      leading={null}
      banner={banner}
      initialActiveKey={currentValue}
      {...(searchTestId === undefined ? {} : { searchTestId })}
      onClose={onClose}
    />
  );
}

interface ProjectPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly PickerItem[];
  /** Accessible name of the window. */
  title?: string;
  placeholder?: string;
  currentValue?: string | null;
  testId?: string;
  /** Runs once the window closed and gave the focus back, so what it opens keeps it. */
  onChoose: (value: string) => void;
}

/**
 * A project picker without actions (PLAN-085): choosing an item closes the window and
 * hands its value back. Same look and keyboard as the project command palette.
 */
export function ProjectPickerDialog({
  open,
  onOpenChange,
  items,
  title = 'Choose a project',
  placeholder,
  currentValue = null,
  testId = 'project-picker',
  onChoose,
}: ProjectPickerDialogProps) {
  const pending = useRef<string | null>(null);
  const { rememberFocus, restoreFocus } = useRestoreFocus();
  return (
    <PaletteDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      testId={testId}
      onOpenAutoFocus={rememberFocus}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        restoreFocus();
        const value = pending.current;
        pending.current = null;
        if (value !== null) onChoose(value);
      }}
    >
      <ProjectPickerStep
        items={items}
        autoFocus={false}
        currentValue={currentValue}
        {...(placeholder === undefined ? {} : { placeholder })}
        onChoose={(value) => {
          pending.current = value;
          onOpenChange(false);
        }}
        onClose={() => onOpenChange(false)}
      />
    </PaletteDialog>
  );
}

interface ProjectPickerFieldProps {
  items: readonly PickerItem[];
  value: string | null;
  onValueChange: (value: string) => void;
  placeholder?: string;
  /** Placeholder of the search field in the window. */
  searchPlaceholder?: string;
  id?: string;
  size?: 'sm' | 'default';
  className?: string;
  disabled?: boolean;
  title?: string;
  'aria-label'?: string | undefined;
  'aria-invalid'?: boolean | undefined;
  'aria-describedby'?: string | undefined;
  'data-testid'?: string | undefined;
}

/**
 * A form field that chooses a project (PLAN-085): looks like a select, opens the project
 * picker window, so a long list can be searched instead of scrolled.
 */
export function ProjectPickerField({
  items,
  value,
  onValueChange,
  placeholder = 'Choose a project',
  searchPlaceholder,
  id,
  size = 'default',
  className,
  disabled,
  title,
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  'data-testid': testId,
}: ProjectPickerFieldProps) {
  const [open, setOpen] = useState(false);
  const chosen = items.find((item) => item.value === value);
  return (
    <>
      <button
        type="button"
        id={id}
        role="combobox"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        title={chosen?.label ?? placeholder}
        data-size={size}
        data-testid={testId}
        className={cn(
          "border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:ring-destructive/40 flex w-fit min-w-0 items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-9 data-[size=sm]:h-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          className,
        )}
        onClick={() => setOpen(true)}
      >
        <span
          className={cn(
            'flex min-w-0 items-center gap-2',
            chosen === undefined && 'text-muted-foreground',
          )}
        >
          {chosen !== undefined &&
            createElement(pickerIcon(chosen), {
              className: 'text-muted-foreground',
              'aria-hidden': true,
            })}
          <span className="truncate">{chosen?.label ?? placeholder}</span>
        </span>
        <ChevronDown className="text-muted-foreground opacity-50" aria-hidden="true" />
      </button>
      <ProjectPickerDialog
        open={open}
        onOpenChange={setOpen}
        items={items}
        title={title ?? ariaLabel ?? 'Choose a project'}
        {...(searchPlaceholder === undefined ? {} : { placeholder: searchPlaceholder })}
        currentValue={value}
        onChoose={(next) => {
          if (next !== value) onValueChange(next);
        }}
      />
    </>
  );
}
