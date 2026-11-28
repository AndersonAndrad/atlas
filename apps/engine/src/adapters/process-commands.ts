import { execFile } from 'node:child_process';

export interface ProcessEntry {
  pid: number;
  ppid: number;
  args: string;
}

const PS_TIMEOUT_MS = 2000;
const PS_MAX_BUFFER = 4 * 1024 * 1024;

/** Parses `ps -A -o pid=,ppid=,args=`. */
export function parsePsOutput(text: string): ProcessEntry[] {
  const entries: ProcessEntry[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match === null) continue;
    entries.push({ pid: Number(match[1]), ppid: Number(match[2]), args: match[3]!.trim() });
  }
  return entries;
}

/**
 * Every process with its parent and command line, read once per overview (PLAN-068). POSIX
 * only; on Windows, or when `ps` fails, the overview shows process names without commands.
 */
export async function listProcesses(platform: NodeJS.Platform): Promise<ProcessEntry[]> {
  if (platform === 'win32') return [];
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-A', '-o', 'pid=,ppid=,args='],
      { timeout: PS_TIMEOUT_MS, maxBuffer: PS_MAX_BUFFER, encoding: 'utf8' },
      (error, stdout) => resolve(error ? [] : parsePsOutput(stdout)),
    );
  });
}

/** What a shell started: its direct children's command lines, the oldest first. */
export function shellCommand(entries: ProcessEntry[], shellPid: number): string | null {
  const children = entries
    .filter((entry) => entry.ppid === shellPid)
    .sort((a, b) => a.pid - b.pid)
    .map((entry) => entry.args)
    .filter((args) => args !== '');
  if (children.length === 0) return null;
  return children.length === 1 ? children[0]! : `${children[0]} (+${children.length - 1} more)`;
}
