import { constants } from 'node:fs';
import { lstat, open, readlink } from 'node:fs/promises';
import path from 'node:path';
import type { GitLineStats } from '@atlas/contracts';

/** Bytes inspected to tell binary from text, as Git does. */
const BINARY_SNIFF_BYTES = 8000;

export interface UntrackedStatLimits {
  /** Files whose lines are counted; the others are left out. */
  maxFiles: number;
  /** Larger files are not read. */
  maxFileBytes: number;
}

/** Defaults shared by the working tree's file list and the line totals of terminals. */
export const UNTRACKED_STAT_LIMITS: UntrackedStatLimits = {
  maxFiles: 200,
  maxFileBytes: 1024 * 1024,
};

/**
 * Reads an untracked file inside the repository. Symbolic links are reported by
 * their target path, as Git does, and never followed.
 */
export async function readUntracked(
  repositoryRoot: string,
  file: string,
  maxBytes: number,
): Promise<{ text: string; binary: boolean; truncated: boolean } | null> {
  const absolute = path.resolve(repositoryRoot, file);
  if (!absolute.startsWith(`${path.resolve(repositoryRoot)}${path.sep}`)) return null;
  try {
    const info = await lstat(absolute);
    if (info.isSymbolicLink())
      return { text: `${await readlink(absolute)}\n`, binary: false, truncated: false };
    if (!info.isFile()) return null;
    // O_NOFOLLOW: the file cannot be swapped for a link between lstat and open.
    const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const buffer = Buffer.alloc(Math.min(info.size, maxBytes));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const data = buffer.subarray(0, bytesRead);
      const binary = data.subarray(0, BINARY_SNIFF_BYTES).includes(0);
      return {
        text: binary ? '' : data.toString('utf8'),
        binary,
        truncated: info.size > maxBytes,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** Lines of untracked files, all of them added. Unreadable and too large files are left out. */
export async function untrackedLineStats(
  repositoryRoot: string,
  paths: readonly string[],
  limits: UntrackedStatLimits,
): Promise<Map<string, GitLineStats>> {
  const stats = new Map<string, GitLineStats>();
  await Promise.all(
    paths.slice(0, limits.maxFiles).map(async (file) => {
      const content = await readUntracked(repositoryRoot, file, limits.maxFileBytes);
      if (content === null || content.truncated) return;
      stats.set(file, {
        added: content.binary ? null : countLines(content.text),
        removed: content.binary ? null : 0,
      });
    }),
  );
  return stats;
}

function countLines(text: string): number {
  if (text === '') return 0;
  const newlines = text.split('\n').length - 1;
  return text.endsWith('\n') ? newlines : newlines + 1;
}
