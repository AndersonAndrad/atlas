import { Check, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface PaletteOption {
  key: string;
  label: string;
  /** Secondary text under the label, such as a command line or a reason. */
  detail?: string;
  icon: LucideIcon;
  spinning?: boolean;
  disabled: boolean;
  /** The current value of the field the palette was opened from. */
  current?: boolean;
  testId: string;
  onSelect: () => void;
}

export interface PaletteSection {
  /** Heading of the section; an empty label shows its options without one. */
  label: string;
  options: PaletteOption[];
}

interface PaletteStepProps {
  autoFocus: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  placeholder: string;
  sections: PaletteSection[];
  empty: string;
  leading: ReactNode;
  /** Shown between the search field and the list, such as an error with a retry. */
  banner?: ReactNode;
  footer?: ReactNode;
  /** Option highlighted when the step opens, such as the current value; the first otherwise. */
  initialActiveKey?: string | null;
  searchTestId?: string;
  onBackspaceEmpty?: () => void;
  onClose: () => void;
}

/**
 * A search field over a list box (PLAN-052, PLAN-085): arrows move, Enter chooses, the
 * pointer works too. Shared by the project command palette and every project picker.
 */
export function PaletteStep({
  autoFocus,
  query,
  onQueryChange,
  placeholder,
  sections,
  empty,
  leading,
  banner,
  footer,
  initialActiveKey,
  searchTestId,
  onBackspaceEmpty,
  onClose,
}: PaletteStepProps) {
  const listId = useId();
  const visibleSections = sections.filter((section) => section.options.length > 0);
  const flat = visibleSections.flatMap((section) => section.options);
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      flat.findIndex((option) => option.key === initialActiveKey),
    ),
  );
  const activeIndex = flat.length === 0 ? -1 : Math.min(active, flat.length - 1);
  const optionId = (index: number) => `${listId}-option-${index}`;

  useEffect(() => {
    if (activeIndex < 0) return;
    document.getElementById(`${listId}-option-${activeIndex}`)?.scrollIntoView({
      block: 'nearest',
    });
  }, [activeIndex, listId]);

  const choose = (index: number) => {
    const option = flat[index];
    if (option !== undefined && !option.disabled) option.onSelect();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (flat.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((activeIndex + step + flat.length) % flat.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(activeIndex);
    } else if (event.key === 'Backspace' && query === '' && onBackspaceEmpty) {
      event.preventDefault();
      onBackspaceEmpty();
    }
  };

  /** Index in `flat` of each section's first option. */
  const offsets = visibleSections.map((_, sectionIndex) =>
    visibleSections
      .slice(0, sectionIndex)
      .reduce((total, section) => total + section.options.length, 0),
  );
  return (
    <>
      <div className="flex items-center gap-2 border-b px-3 py-2">
        {leading}
        <input
          autoFocus={autoFocus}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          aria-label={placeholder}
          className="placeholder:text-muted-foreground h-9 min-w-0 flex-1 bg-transparent px-1 text-sm outline-none"
          placeholder={placeholder}
          value={query}
          onChange={(event) => {
            setActive(0);
            onQueryChange(event.target.value);
          }}
          onKeyDown={onKeyDown}
          spellCheck={false}
          autoComplete="off"
          data-testid={searchTestId}
        />
        <Button variant="ghost" size="icon-xs" aria-label="Close" title="Close" onClick={onClose}>
          <X />
        </Button>
      </div>
      {banner}
      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        <ul id={listId} role="listbox" aria-label={placeholder} className="flex flex-col">
          {visibleSections.map((section, sectionIndex) => (
            <li
              key={section.label || `section-${sectionIndex}`}
              role="presentation"
              className="flex flex-col pb-2"
            >
              {section.label !== '' && (
                <p
                  className="text-muted-foreground px-4 pt-2 pb-1 text-xs font-medium"
                  aria-hidden="true"
                >
                  {section.label}
                </p>
              )}
              <ul
                role="group"
                aria-label={section.label || undefined}
                className="flex flex-col px-2"
              >
                {section.options.map((option, optionIndex) => {
                  const position = (offsets[sectionIndex] ?? 0) + optionIndex;
                  return (
                    <li
                      key={option.key}
                      id={optionId(position)}
                      role="option"
                      aria-selected={position === activeIndex}
                      aria-disabled={option.disabled || undefined}
                      aria-current={option.current || undefined}
                      data-testid={option.testId}
                      className={cn(
                        'flex min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-sm',
                        position === activeIndex && 'bg-accent text-accent-foreground',
                        option.disabled && 'cursor-default opacity-50',
                      )}
                      onPointerMove={() => position !== activeIndex && setActive(position)}
                      // Keeps the focus in the search field.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => choose(position)}
                    >
                      <option.icon
                        className={cn(
                          'text-muted-foreground size-4 shrink-0',
                          option.spinning && 'animate-spin',
                        )}
                        aria-hidden="true"
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{option.label}</span>
                        {option.detail && (
                          <code className="text-muted-foreground truncate font-mono text-[11px]">
                            {option.detail}
                          </code>
                        )}
                      </span>
                      {option.current && (
                        <Check
                          className="text-muted-foreground size-4 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
        {flat.length === 0 && empty !== '' && (
          <p className="text-muted-foreground px-4 py-6 text-center text-sm" role="status">
            {empty}
          </p>
        )}
      </div>
      {footer}
    </>
  );
}
