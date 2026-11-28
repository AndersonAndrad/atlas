import type { ProjectWorktreeView } from '@atlas/contracts';
import { FolderGit2, GitMerge, SquareTerminal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { relativeTime } from '@/components/git/git-format';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';

/**
 * One worktree of a team (PLAN-067): where it is, what it has, and the actions to review it
 * in Git, open a terminal there, merge it into its base and remove it. Removing never
 * discards uncommitted work without an explicit confirmation (R3).
 */
export function WorktreeCard({
  worktree,
  onOpenGit,
  onChanged,
}: {
  worktree: ProjectWorktreeView;
  onOpenGit: (repositoryRoot: string) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [discard, setDiscard] = useState(false);
  const dirty = (worktree.changedFiles ?? 0) > 0;
  // Merging what is committed is safe while a team works: the merge runs in the project
  // folder and the branch can keep growing. Removing is not (the server refuses it).
  const canMerge = worktree.present && (worktree.ahead ?? 0) > 0 && !dirty;

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ tone: 'ok', text: await work() });
      onChanged();
    } catch (caught) {
      setMessage({ tone: 'error', text: errorMessage(caught) });
    } finally {
      setBusy(false);
    }
  };

  const merge = () =>
    run(async () => {
      const result = await unwrap(api().worktrees.merge(worktree.id));
      return result.operation.summary ?? 'Merged.';
    });

  const remove = () =>
    run(async () => {
      const result = await unwrap(
        api().worktrees.remove({
          worktreeId: worktree.id,
          deleteBranch,
          discardChanges: dirty && discard,
        }),
      );
      setRemoving(false);
      return (
        result.note ?? (result.branchDeleted ? 'Worktree and branch removed.' : 'Worktree removed.')
      );
    });

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3" data-testid="worktree-card">
      <div className="flex flex-wrap items-center gap-2">
        <FolderGit2 className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate font-mono text-sm" title={worktree.branch}>
          {worktree.branch}
        </span>
        {!worktree.present && <Badge variant="outline">Folder missing</Badge>}
        {worktree.teamActive && <Badge variant="outline">Team working</Badge>}
      </div>
      <p className="text-muted-foreground truncate font-mono text-xs" title={worktree.path}>
        {worktree.path}
      </p>
      <p className="text-muted-foreground text-xs" data-testid="worktree-state">
        From {worktree.baseBranch} ·{' '}
        {worktree.ahead === null
          ? 'commits unknown'
          : `${worktree.ahead} ${worktree.ahead === 1 ? 'commit' : 'commits'} to merge`}{' '}
        ·{' '}
        {worktree.changedFiles === null
          ? 'changes unknown'
          : `${worktree.changedFiles} uncommitted ${worktree.changedFiles === 1 ? 'file' : 'files'}`}
        {worktree.mergedAt !== null && ` · last merged ${relativeTime(worktree.mergedAt)}`}
      </p>
      {message && (
        <Alert variant={message.tone === 'error' ? 'destructive' : 'default'} role="status">
          <AlertDescription>{message.text}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !worktree.present}
          onClick={() => onOpenGit(worktree.path)}
        >
          <FolderGit2 />
          Review in Git
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !worktree.present}
          onClick={() =>
            void run(async () => {
              await unwrap(api().worktrees.openTerminal(worktree.id));
              return 'A terminal opened in the worktree.';
            })
          }
        >
          <SquareTerminal />
          Open terminal
        </Button>
        <Button
          size="sm"
          disabled={busy || !canMerge}
          title={
            canMerge
              ? `Merge ${worktree.branch} into ${worktree.baseBranch} in the project folder`
              : dirty
                ? 'Commit the changes in the worktree first'
                : 'Nothing to merge yet'
          }
          onClick={() => void merge()}
          data-testid="worktree-merge"
        >
          <GitMerge />
          Merge into {worktree.baseBranch}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || worktree.teamActive}
          onClick={() => {
            setDiscard(false);
            setRemoving(true);
          }}
          data-testid="worktree-remove"
        >
          <Trash2 />
          Remove
        </Button>
      </div>

      <Dialog open={removing} onOpenChange={(open) => !busy && setRemoving(open)}>
        <DialogContent data-testid="worktree-remove-dialog">
          <DialogHeader>
            <DialogTitle>Remove the worktree?</DialogTitle>
            <DialogDescription>
              The folder {worktree.path} is deleted. Commits stay on the branch.
            </DialogDescription>
          </DialogHeader>
          {dirty && (
            <Alert variant="destructive">
              <AlertDescription>
                {worktree.changedFiles} uncommitted{' '}
                {worktree.changedFiles === 1 ? 'file is' : 'files are'} in the worktree and would be
                lost. Commit them first, or confirm below.
              </AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col gap-3">
            {dirty && (
              <div className="flex items-center gap-2">
                <Checkbox
                  id={`discard-${worktree.id}`}
                  checked={discard}
                  onCheckedChange={(checked) => setDiscard(checked === true)}
                />
                <Label htmlFor={`discard-${worktree.id}`}>Discard the uncommitted changes</Label>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Checkbox
                id={`branch-${worktree.id}`}
                checked={deleteBranch}
                onCheckedChange={(checked) => setDeleteBranch(checked === true)}
              />
              <Label htmlFor={`branch-${worktree.id}`}>
                Delete the branch when {worktree.baseBranch} has all its commits
              </Label>
            </div>
          </div>
          {message?.tone === 'error' && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{message.text}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setRemoving(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || (dirty && !discard)}
              onClick={() => void remove()}
              data-testid="worktree-remove-confirm"
            >
              Remove worktree
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
