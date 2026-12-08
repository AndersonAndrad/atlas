import { useRef } from 'react';

/**
 * Gives the focus back to what had it before a surface opened from a shortcut or a button,
 * such as the terminal, instead of leaving it on the page body (opened without a trigger).
 */
export function useRestoreFocus() {
  const previous = useRef<HTMLElement | null>(null);
  return {
    rememberFocus: () => {
      previous.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    restoreFocus: () => {
      const element = previous.current;
      previous.current = null;
      if (element?.isConnected) element.focus();
    },
  };
}
