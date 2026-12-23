import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../../../tests/support/temp.js';
import { ShellEnvironment } from '../src/adapters/shell-environment.js';
import { parseTurnEvent, parseWrapperEvent } from '../src/llm-session-tracker.js';
import { ProjectConfigStore } from '../src/project-config.js';
import { REAL_CLAUDE_IN_POWERSHELL } from '../src/windows-claude-wrapper.js';

const TERMINAL_ID = '00000000-0000-4000-8000-0000000000aa';

const storeIn = (dataDir: string) =>
  new ProjectConfigStore({ dataDir, platform: 'win32', now: () => new Date() });

describe('Windows terminal variables (PLAN-091)', () => {
  it('puts the wrapper first on the existing Path, with or without a project', () => {
    const store = storeIn('/data');
    for (const projectId of [null, 'p1']) {
      const variables = store.terminalVariables(
        { projectId, cwd: '/', terminalId: TERMINAL_ID },
        { Path: 'C:\\Windows' },
      );
      expect(variables.Path).toBe(`${store.binDir};C:\\Windows`);
      expect(variables.PATH).toBeUndefined();
      expect(variables.ATLAS_EVENTS_DIR).toBe(store.eventsDir);
      expect(variables.ATLAS_RUN_SEED).toMatch(/^\d{8}$/);
    }
  });

  it('never inherits the seed of an outer ATLAS terminal', () => {
    const environment = new ShellEnvironment({
      env: { ATLAS_RUN_SEED: '12345678' },
      platform: 'win32',
      appVersion: '1',
    });
    expect(environment.shellEnvironment().ATLAS_RUN_SEED).toBeUndefined();
  });
});

describe.skipIf(process.platform !== 'win32')('Windows Claude Code wrapper (PLAN-091)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let store: ProjectConfigStore;
  let realDir: string;
  const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  const environment = (extra: Record<string, string> = {}) => ({
    SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: [store.binDir, realDir, system].join(';'),
    ...extra,
  });
  const tracked = () =>
    environment({
      ATLAS_TERMINAL_ID: TERMINAL_ID,
      ATLAS_EVENTS_DIR: store.eventsDir,
      ATLAS_RUN_SEED: '12345678',
    });
  const run = (command: string, env: Record<string, string>) =>
    spawnSync(powershell, ['-NoProfile', '-Command', `${command}; exit $LASTEXITCODE`], {
      encoding: 'utf8',
      env,
    });
  const events = () =>
    readdirSync(store.eventsDir).map(
      (name) => JSON.parse(readFileSync(path.join(store.eventsDir, name), 'utf8')) as unknown,
    );

  beforeEach(async () => {
    temp = createTempDir();
    // Spaces, accents and parentheses, as in real user folders.
    store = storeIn(path.join(temp.dir, 'José (dev) data'));
    realDir = path.join(temp.dir, 'real ção bin');
    mkdirSync(realDir);
    writeFileSync(
      path.join(realDir, 'claude.cmd'),
      '@echo off\r\necho RUN:%ATLAS_RUN%\r\necho ARGS:%*\r\nexit /b 3\r\n',
    );
    await store.installWrappers();
  });
  afterEach(() => temp.cleanup());

  it('reports the session with the arguments and exit code of the real CLI', () => {
    const result = run('claude "fix a & b (now)" --model opus', tracked());
    expect(result.status).toBe(3);
    const runId = /^RUN:(\S+)/m.exec(result.stdout)?.[1];
    expect(runId).toMatch(/^12345678T\d{6}-\d+$/);
    const args = /^ARGS:(.*)$/m.exec(result.stdout)![1]!.trim();
    expect(args).toMatch(/^--settings "[^"]+\\bin\\claude-settings\.json" /);
    expect(args.endsWith('"fix a & b (now)" --model opus')).toBe(true);
    const parsed = events().map(parseWrapperEvent);
    expect(parsed.map((event) => [event?.event, event?.exitCode, event?.run])).toEqual([
      ['end', 3, runId],
      ['start', null, runId],
    ]);
    expect(parsed[0]).toMatchObject({ terminalId: TERMINAL_ID, projectId: '' });
  });

  it('runs subcommands, own settings and other terminals unchanged', () => {
    for (const [command, env, expected] of [
      ['claude mcp list', tracked(), 'mcp list'],
      ['claude --version', tracked(), '--version'],
      ['claude hello', environment(), 'hello'],
    ] as const) {
      expect(/^ARGS:(.*)$/m.exec(run(command, env).stdout)![1]!.trim()).toBe(expected);
    }
    expect(events()).toEqual([]);
    for (const own of ['--settings mine.json', '--settings=mine.json']) {
      const output = run(`claude hi ${own}`, tracked()).stdout;
      expect(output).toContain(`ARGS:hi ${own}`);
      expect(output).not.toContain('claude-settings.json');
    }
  });

  it('prefers claude.exe and fails like a missing command without the CLI', () => {
    copyFileSync(path.join(system, 'whoami.exe'), path.join(realDir, 'claude.exe'));
    expect(run('claude', environment()).stdout).not.toContain('ARGS:');
    const missing = run('claude', environment({ PATH: `${store.binDir};${system}` }));
    expect(missing.status).toBe(127);
    expect(missing.stderr).toContain('claude: command not found');
  });

  it('gives prompts of several lines to the real CLI, past the wrapper', () => {
    copyFileSync(process.execPath, path.join(realDir, 'claude.exe'));
    const prompt = path.join(temp.dir, 'prompt.md');
    // Node stands in for Claude Code: it runs the "prompt" it receives as one argument.
    writeFileSync(prompt, "console.log('first')\nconsole.log('second')\n");
    const output = run(
      `${REAL_CLAUDE_IN_POWERSHELL} -e (Get-Content -Raw -LiteralPath '${prompt}')`,
      tracked(),
    ).stdout;
    expect(output.trim().split(/\r?\n/)).toEqual(['first', 'second']);
    expect(events()).toEqual([]);
  });

  it('writes each turn through the hooks of the settings file', () => {
    const settings = JSON.parse(
      readFileSync(path.join(store.binDir, 'claude-settings.json'), 'utf8'),
    ) as { hooks: Record<string, { hooks: { command: string; args: string[] }[] }[]> };
    const env = { ...tracked(), ATLAS_RUN: '12345678T101010-42' };
    for (const [event, index, phase] of [
      ['UserPromptSubmit', 0, 'WORKING'],
      ['PostToolUse', 0, 'WORKING'],
      ['Stop', 0, 'RESPONDED'],
      ['Notification', 0, 'WAITING'],
      ['Notification', 1, 'IDLE'],
    ] as const) {
      const hook = settings.hooks[event]![index]!.hooks[0]!;
      const ran = spawnSync(hook.command, hook.args, { input: '{}', encoding: 'utf8', env });
      expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, '', '']);
      // One file per run: the newest phase replaces the previous one.
      expect(events().map(parseTurnEvent)).toMatchObject([{ run: env.ATLAS_RUN, phase }]);
    }
    const hookFile = path.join(store.binDir, 'atlas-hook.cmd');
    spawnSync('cmd.exe', ['/d', '/c', 'call', hookFile, 'other'], { env });
    expect(events().map(parseTurnEvent)).toMatchObject([{ phase: 'IDLE' }]);
  });
});
