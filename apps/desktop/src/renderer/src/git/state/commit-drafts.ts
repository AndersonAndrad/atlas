/**
 * Commit messages typed but not committed yet, by repository (PLAN-068). They survive closing
 * the commit dialog or leaving the Git view, and live only as long as the window: closing
 * ATLAS discards them.
 */
const drafts = new Map<string, string>();

export function commitDraft(repositoryRoot: string): string | null {
  return drafts.get(repositoryRoot) ?? null;
}

export function saveCommitDraft(repositoryRoot: string, message: string): void {
  if (message.trim() === '') drafts.delete(repositoryRoot);
  else drafts.set(repositoryRoot, message);
}

export function clearCommitDraft(repositoryRoot: string): void {
  drafts.delete(repositoryRoot);
}
