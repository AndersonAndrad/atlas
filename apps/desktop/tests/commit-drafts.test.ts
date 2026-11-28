import { describe, expect, it } from 'vitest';
import {
  clearCommitDraft,
  commitDraft,
  saveCommitDraft,
} from '../src/renderer/src/git/state/commit-drafts';

describe('commit message drafts (PLAN-068)', () => {
  it('keeps a typed message per repository until it is committed or emptied', () => {
    expect(commitDraft('/a')).toBeNull();
    saveCommitDraft('/a', 'feat: half written');
    saveCommitDraft('/b', 'fix: other');
    expect(commitDraft('/a')).toBe('feat: half written');
    expect(commitDraft('/b')).toBe('fix: other');
    saveCommitDraft('/a', '   ');
    expect(commitDraft('/a')).toBeNull();
    clearCommitDraft('/b');
    expect(commitDraft('/b')).toBeNull();
  });
});
