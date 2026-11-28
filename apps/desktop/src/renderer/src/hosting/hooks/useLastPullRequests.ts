import type { HostingPullRequestScan } from '@atlas/contracts';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { onTerminalLifecycle } from '@/terminal/state/terminal-events';

/**
 * The last open pull requests read by the Engine (SDD-024 Task 04 Milestone B), reloaded
 * when any refresh finishes, by hand or automatic (Milestone C). Never asks the providers.
 */
export function useLastPullRequests(): {
  scan: HostingPullRequestScan | null;
  loading: boolean;
  error: string | null;
  setScan: (scan: HostingPullRequestScan) => void;
} {
  const [scan, setScan] = useState<HostingPullRequestScan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Answers may arrive out of order; only the latest request is applied.
  const latest = useRef(0);

  useEffect(() => {
    const load = () => {
      const request = ++latest.current;
      unwrap(api().hosting.lastPullRequests()).then(
        (value) => {
          if (request !== latest.current) return;
          setScan(value);
          setError(null);
          setLoading(false);
        },
        (caught: unknown) => {
          if (request !== latest.current) return;
          setError(errorMessage(caught));
          setLoading(false);
        },
      );
    };
    load();
    const unsubscribe = onTerminalLifecycle((event) => {
      if (event.type === 'pull-requests') load();
    });
    return () => {
      latest.current += 1;
      unsubscribe();
    };
  }, []);

  return {
    scan,
    loading,
    error,
    setScan: (next) => {
      latest.current += 1;
      setScan(next);
    },
  };
}
