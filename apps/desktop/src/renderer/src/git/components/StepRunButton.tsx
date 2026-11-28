import { PreCommitStepSchema, type PreCommitStepRun } from '@atlas/contracts';
import { Play } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { fromDraft, type StepDraft } from '../commit-steps';

/**
 * Runs one commit check as typed, before saving (PLAN-068): in the project folder, with a new
 * terminal's environment, exactly as a commit would. Shows whether it passed, why, and the
 * end of its output.
 */
export function StepRunButton({
  projectId,
  step,
  index,
}: {
  projectId: string;
  step: StepDraft;
  index: number;
}) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PreCommitStepRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);

  const run = async () => {
    setError(null);
    setResult(null);
    const parsed = PreCommitStepSchema.safeParse(fromDraft(step));
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Complete the step before running it.');
      return;
    }
    const id = crypto.randomUUID();
    setRunId(id);
    setRunning(true);
    try {
      setResult(
        await unwrap(api().git.runPreCommitStep({ runId: id, projectId, step: parsed.data })),
      );
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRunning(false);
      setRunId(null);
    }
  };

  return (
    <div className="flex flex-col gap-1" data-testid="commit-step-run">
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="self-start"
        disabled={running}
        onClick={() => void run()}
        aria-label={`Run step ${index + 1} now`}
      >
        <Play />
        {running ? 'Running…' : 'Run now'}
      </Button>
      {running && runId !== null && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="self-start"
          onClick={() => void api().git.cancelPreCommitStep(runId)}
        >
          Stop
        </Button>
      )}
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="flex flex-col gap-1" role="status">
          <p
            className={cn(
              'text-xs font-medium',
              result.status === 'passed' ? 'text-success' : 'text-destructive',
            )}
            data-testid="commit-step-run-status"
          >
            {result.status === 'passed'
              ? 'Passed'
              : result.status === 'cancelled'
                ? 'Stopped'
                : 'Failed'}{' '}
            · {result.detail} · {(result.durationMs / 1000).toFixed(1)} s
          </p>
          {result.output.trim() !== '' && (
            <pre className="bg-muted/40 max-h-40 overflow-auto rounded p-2 font-mono text-[11px] whitespace-pre-wrap">
              {result.output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
