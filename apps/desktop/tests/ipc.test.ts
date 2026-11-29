import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_GIT_PREFERENCES,
  EXPO_TOKEN_CREDENTIAL_ID,
  DEFAULT_PROJECT_GIT_SETTINGS,
  IPC_CHANNELS,
  IPC_SEND_CHANNELS,
  ENGINE_METHOD_PARAMS,
  type AppBuildsAccountOverview,
  type AppBuildsOverview,
  type EngineMethod,
  type AtlasSession,
  type AtlasSessionDetails,
  type DirectoryChoice,
  type GitCommitContext,
  type GitOperation,
  type GitRepositoryEntry,
  type ProjectGitSettings,
  type GitWorkingTree,
  type IpcResult,
  type Project,
  type TerminalAttachment,
  type TerminalEvent,
  type TerminalSession,
} from '@atlas/contracts';
import { createEngine, createEngineDispatcher, type Engine } from '@atlas/engine';
import { noopLogger } from '@atlas/shared';
import {
  FakeMirrorFactory,
  FakePtySpawner,
  FakeShellProvider,
} from '../../../tests/support/fake-terminal.js';
import { createTempDir } from '../../../tests/support/temp.js';
import type { EngineCaller } from '../src/main/engine-client.js';
import { registerIpcHandlers } from '../src/main/ipc.js';

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<IpcResult<unknown>>;
type Listener = (event: IpcMainEvent, ...args: unknown[]) => void;

describe('desktop IPC handlers', () => {
  let temp: ReturnType<typeof createTempDir>;
  let engine: Engine;
  let handlers: Map<string, Handler>;
  let listeners: Map<string, Listener>;
  let spawner: FakePtySpawner;
  let events: { event: TerminalEvent; subscriberId: string | undefined }[];
  let trusted: boolean;
  let pickedPath: string | undefined;
  let workspace: string;
  let copied: string[] = [];
  let saved: { suggestedName: string; text: string }[] = [];
  let revealed: string[] = [];
  let opened: string[] = [];
  let trashed: string[] = [];
  let shortcuts: boolean[] = [];
  let unsaved: number[] = [];
  let savePath: string | null = null;
  let vault: Map<string, string>;
  let vaultAvailable: boolean;
  let forwarded: { method: string; params: unknown[] }[];

  const trustedEvent = {} as IpcMainInvokeEvent;
  const invoke = <T>(channel: string, ...args: unknown[]) =>
    handlers.get(channel)!(trustedEvent, ...args) as Promise<IpcResult<T>>;
  const send = (channel: string, ...args: unknown[]) =>
    listeners.get(channel)!({} as IpcMainEvent, ...args);
  const registerProject = async () => {
    await invoke(IPC_CHANNELS.chooseDirectory);
    const created = await invoke<Project>(IPC_CHANNELS.createProject, {
      name: 'W',
      workspacePath: workspace,
    });
    return (created as { ok: true; data: Project }).data;
  };

  beforeEach(async () => {
    temp = createTempDir();
    workspace = path.join(temp.dir, 'workspace');
    mkdirSync(workspace);
    spawner = new FakePtySpawner();
    engine = createEngine({
      dataDir: path.join(temp.dir, 'data'),
      // Hosting tests never reach a real provider: this port refuses connections.
      env: { ...process.env, ATLAS_GITHUB_API_URL: 'http://127.0.0.1:1' },
      terminals: {
        spawner,
        mirrors: new FakeMirrorFactory(),
        shells: new FakeShellProvider(),
      },
    });
    await engine.initialize();
    events = [];
    saved = [];
    revealed = [];
    opened = [];
    trashed = [];
    shortcuts = [];
    unsaved = [];
    vault = new Map();
    vaultAvailable = true;
    engine.terminals!.onEvent((event, subscriberId) => events.push({ event, subscriberId }));
    const dispatcher = createEngineDispatcher(engine);
    forwarded = [];
    const caller: EngineCaller = {
      call: (method, ...params) => {
        forwarded.push({ method, params });
        return dispatcher.call(method, params, 'desktop') as never;
      },
    };
    handlers = new Map();
    listeners = new Map();
    trusted = true;
    pickedPath = workspace;
    registerIpcHandlers({
      ipcMain: {
        handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
        removeHandler: (channel: string) => handlers.delete(channel),
        on: (channel: string, listener: Listener) => listeners.set(channel, listener),
        removeAllListeners: (channel: string) => listeners.delete(channel),
      } as never,
      engine: caller,
      logger: noopLogger,
      subscriberId: () => 'desktop-1-0',
      appInfo: async () => ({ desktopVersion: '0.4.0' }) as never,
      writeClipboard: async (text: string, target: string) => {
        copied.push(target === 'clipboard' ? text : `${target}:${text}`);
      },
      readClipboard: async (target: string) =>
        target === 'selection' ? 'primary text' : 'clipboard text',
      saveTextFile: async (suggestedName: string, text: string) => {
        saved.push({ suggestedName, text });
        return true;
      },
      chooseSavePath: async () => savePath,
      revealPath: (absolutePath: string) => revealed.push(absolutePath),
      openExternal: async (url: string) => {
        opened.push(url);
      },
      trashPath: async (absolutePath: string) => {
        trashed.push(absolutePath);
      },
      setTerminalShortcuts: (enabled: boolean) => shortcuts.push(enabled),
      setUnsavedFiles: (count: number) => unsaved.push(count),
      hostingVault: {
        status: () => ({ available: vaultAvailable, reason: vaultAvailable ? null : 'No store.' }),
        save: async (accountId: string, token: string) => {
          if (!vaultAvailable) throw new Error('unavailable');
          vault.set(accountId, token);
        },
        remove: async (accountId: string) => void vault.delete(accountId),
      },
      setHostingCredential: async (accountId: string, token: string | null) =>
        engine.setHostingCredential(accountId, token),
      isTrustedSender: () => trusted,
      showOpenDialog: async () =>
        pickedPath === undefined
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [pickedPath] },
    });
  });
  afterEach(async () => {
    await engine.shutdown();
    temp.cleanup();
  });

  it('registers exactly the declared channels', () => {
    expect([...handlers.keys()].sort()).toEqual(Object.values(IPC_CHANNELS).sort());
    expect([...listeners.keys()].sort()).toEqual(Object.values(IPC_SEND_CHANNELS).sort());
  });

  it('stores hosting tokens through the vault and never returns them (SDD-024 Task 04)', async () => {
    const created = await invoke<{ id: string }>(IPC_CHANNELS.hostingCreateAccount, {
      provider: 'GITHUB',
      label: 'Work',
    });
    expect(created.ok).toBe(true);
    const accountId = (created as { data: { id: string } }).data.id;
    // A token for an unknown account is refused before anything is stored.
    expect(
      await invoke(IPC_CHANNELS.hostingSaveCredential, {
        accountId: '00000000-0000-4000-8000-0000000000ff',
        token: 'ghp_x',
      }),
    ).toMatchObject({ ok: false, error: { code: 'HOSTING_ACCOUNT_NOT_FOUND' } });
    expect(
      await invoke(IPC_CHANNELS.hostingSaveCredential, { accountId, token: 'has space' }),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    // The Engine tests the account with the handed token; no provider answers here.
    const saved = await invoke(IPC_CHANNELS.hostingSaveCredential, {
      accountId,
      token: 'ghp_secret_value',
    });
    expect(saved).toMatchObject({ ok: true, data: { hasCredential: true, state: 'UNREACHABLE' } });
    expect(vault.get(accountId)).toBe('ghp_secret_value');
    const listed = await invoke(IPC_CHANNELS.hostingAccounts);
    expect(JSON.stringify([saved, listed])).not.toContain('ghp_secret_value');

    expect(await invoke(IPC_CHANNELS.hostingRemoveAccount, accountId)).toEqual({
      ok: true,
      data: null,
    });
    expect(vault.has(accountId)).toBe(false);
    expect(await invoke(IPC_CHANNELS.hostingAccounts)).toEqual({ ok: true, data: [] });
    vaultAvailable = false;
    expect(await invoke(IPC_CHANNELS.hostingCredentialStatus)).toEqual({
      ok: true,
      data: { available: false, reason: 'No store.' },
    });
  });

  it('opens only expo.dev pages and keeps the Expo token in the vault (PLAN-069)', async () => {
    expect(
      await invoke(
        IPC_CHANNELS.appBuildsOpenPage,
        'https://expo.dev/accounts/a/projects/b/builds/c',
      ),
    ).toEqual({ ok: true, data: null });
    for (const url of [
      'http://expo.dev/x',
      'https://expo.dev.evil.example/x',
      'https://evil.example',
    ]) {
      expect(await invoke(IPC_CHANNELS.appBuildsOpenPage, url)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
    expect(opened).toEqual(['https://expo.dev/accounts/a/projects/b/builds/c']);

    expect(await invoke(IPC_CHANNELS.appBuildsSetToken, 'expo_token_value_123')).toEqual({
      ok: true,
      data: null,
    });
    expect(vault.get(EXPO_TOKEN_CREDENTIAL_ID)).toBe('expo_token_value_123');
    expect(await invoke(IPC_CHANNELS.appBuildsSetToken, 'has space token')).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    await invoke(IPC_CHANNELS.appBuildsRemoveToken);
    expect(vault.has(EXPO_TOKEN_CREDENTIAL_ID)).toBe(false);

    // The window names a build and a file name; the folder comes from the save dialog.
    savePath = null;
    expect(
      await invoke(
        IPC_CHANNELS.appBuildsDownload,
        '11111111-1111-4111-8111-111111111111',
        'app-1.0.0.apk',
      ),
    ).toEqual({ ok: true, data: null });
    expect(
      await invoke(
        IPC_CHANNELS.appBuildsDownload,
        '11111111-1111-4111-8111-111111111111',
        '../escape/app.apk',
      ),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  });

  it('reads the App Builds overview with the Engine input shape (PLAN-070)', async () => {
    // A fake project-local eas keeps the test away from any real CLI.
    const bin = path.join(workspace, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      path.join(bin, 'eas'),
      '#!/bin/sh\ncase "$1" in\n  --version) echo "eas-cli/16.3.1 test";;\n  whoami) echo tester;;\n  *) exit 1;;\nesac\n',
      { mode: 0o755 },
    );
    writeFileSync(path.join(workspace, 'eas.json'), JSON.stringify({ build: { preview: {} } }));
    const project = await registerProject();

    const overview = await invoke<AppBuildsOverview>(IPC_CHANNELS.appBuildsOverview, {
      projectId: project.id,
    });
    expect(overview).toMatchObject({
      ok: true,
      data: {
        apps: [{ projectId: project.id, appDir: '', profiles: ['preview'] }],
        cli: { available: true, location: 'project', version: '16.3.1' },
        account: 'tester',
        accountState: 'LOGGED_IN',
      },
    });
    // The old bare id is refused by the main process before it reaches the Engine.
    forwarded = [];
    expect(await invoke(IPC_CHANNELS.appBuildsOverview, project.id)).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(forwarded).toEqual([]);

    // No project selected: the apps of every registered project, tagged with it.
    const account = await invoke<AppBuildsAccountOverview>(IPC_CHANNELS.appBuildsAccountOverview);
    expect(account).toMatchObject({
      ok: true,
      data: {
        apps: [{ projectId: project.id, projectName: 'W', appDir: '' }],
        skippedProjects: [],
        truncated: false,
      },
    });
  });

  it('forwards App Builds arguments the Engine accepts (PLAN-070)', async () => {
    const buildId = '11111111-1111-4111-8111-111111111111';
    const projectId = '00000000-0000-4000-8000-0000000000a1';
    savePath = path.join(temp.dir, 'app.apk');
    const calls: [string, ...unknown[]][] = [
      [IPC_CHANNELS.appBuildsOverview, { projectId }],
      [IPC_CHANNELS.appBuildsAccountOverview],
      [IPC_CHANNELS.appBuildsList, { projectId, appDir: '' }],
      [
        IPC_CHANNELS.appBuildsStart,
        { projectId, appDir: '', platform: 'android', profile: 'preview', confirm: true },
      ],
      [IPC_CHANNELS.appBuildsRefresh, buildId],
      [
        IPC_CHANNELS.appBuildsSetValidation,
        { buildId, installed: true, tested: false, versionChecked: false, note: null },
      ],
      [IPC_CHANNELS.appBuildsDownload, buildId, 'app.apk'],
    ];
    for (const [channel, ...args] of calls) await invoke(channel, ...args);
    expect(forwarded.map((call) => call.method)).toEqual([
      'appBuilds.overview',
      'appBuilds.accountOverview',
      'appBuilds.list',
      'appBuilds.start',
      'appBuilds.refresh',
      'appBuilds.setValidation',
      'appBuilds.download',
    ]);
    // What the preload sends reaches the Engine unchanged (PLAN-074): the overview as
    // `{ projectId }`, never a bare id, and the account overview with no arguments.
    expect(forwarded[0]).toEqual({ method: 'appBuilds.overview', params: [{ projectId }] });
    expect(forwarded[1]).toEqual({ method: 'appBuilds.accountOverview', params: [] });
    // Desktop only: the CLI client cannot read the account-wide overview.
    await expect(
      createEngineDispatcher(engine).call('appBuilds.accountOverview', [], 'cli'),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    for (const { method, params } of forwarded) {
      expect(ENGINE_METHOD_PARAMS[method as EngineMethod].safeParse(params).success, method).toBe(
        true,
      );
    }
  });

  it('forwards the team console channels the Engine accepts, desktop only (SDD-028)', async () => {
    const project = await registerProject();
    const target = { projectId: project.id };
    const team = '11111111-1111-4111-8111-111111111111';
    forwarded = [];
    expect(await invoke(IPC_CHANNELS.aiActiveTeamExecutions)).toEqual({ ok: true, data: [] });
    expect(await invoke(IPC_CHANNELS.aiTeamPreferences)).toEqual({
      ok: true,
      data: { attentionMinutes: 5 },
    });
    expect(await invoke(IPC_CHANNELS.aiSetTeamPreferences, { attentionMinutes: 7 })).toEqual({
      ok: true,
      data: { attentionMinutes: 7 },
    });
    expect(await invoke(IPC_CHANNELS.aiTeamPreferences)).toEqual({
      ok: true,
      data: { attentionMinutes: 7 },
    });
    // An unknown team reaches the Engine, which refuses it without internal detail.
    expect(await invoke(IPC_CHANNELS.aiMarkTeamStageSeen, target, team, 1)).toMatchObject({
      ok: false,
    });
    expect(
      await invoke(IPC_CHANNELS.aiContinueTeamExecution, target, team, 'retry', 2),
    ).toMatchObject({ ok: false });
    expect(await invoke(IPC_CHANNELS.aiContinueTeamExecution, target, team, 'next')).toMatchObject({
      ok: false,
    });
    expect(forwarded.map((call) => call.method)).toEqual([
      'ai.activeTeamExecutions',
      'team.getPreferences',
      'team.setPreferences',
      'team.getPreferences',
      'ai.markTeamStageSeen',
      'ai.continueTeamExecution',
      'ai.continueTeamExecution',
    ]);
    expect(forwarded[5]?.params).toEqual([target, team, 'retry', 2]);
    // Without a member, the call keeps its old shape: no trailing undefined is sent.
    expect(forwarded[6]?.params).toEqual([target, team, 'next']);
    for (const { method, params } of forwarded) {
      expect(ENGINE_METHOD_PARAMS[method as EngineMethod].safeParse(params).success, method).toBe(
        true,
      );
    }

    // Out-of-range indexes, unknown actions and bad minutes never reach the Engine.
    forwarded = [];
    for (const [channel, ...args] of [
      [IPC_CHANNELS.aiContinueTeamExecution, target, team, 'retry', 6],
      [IPC_CHANNELS.aiContinueTeamExecution, target, team, 'retry', -1],
      [IPC_CHANNELS.aiContinueTeamExecution, target, team, 'retry', 1.5],
      [IPC_CHANNELS.aiContinueTeamExecution, target, team, 'cancel', 0],
      [IPC_CHANNELS.aiMarkTeamStageSeen, target, team, 6],
      [IPC_CHANNELS.aiMarkTeamStageSeen, target, 'not-a-uuid', 0],
      [IPC_CHANNELS.aiSetTeamPreferences, { attentionMinutes: 0 }],
      [IPC_CHANNELS.aiSetTeamPreferences, { attentionMinutes: 61 }],
      [IPC_CHANNELS.aiSetTeamPreferences, { attentionMinutes: 5, extra: true }],
      [IPC_CHANNELS.aiActiveTeamExecutions, 'extra'],
    ] as [string, ...unknown[]][]) {
      expect(await invoke(channel, ...args), channel).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
    expect(forwarded).toEqual([]);

    // The CLI cannot list every project's teams or change what the console uses.
    const dispatcher = createEngineDispatcher(engine);
    for (const [method, params] of [
      ['ai.activeTeamExecutions', []],
      ['ai.markTeamStageSeen', [target, team, 0]],
      ['team.getPreferences', []],
      ['team.setPreferences', [{ attentionMinutes: 5 }]],
    ] as [EngineMethod, unknown[]][]) {
      await expect(dispatcher.call(method, params, 'cli'), method).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    }
  });

  it('stores system notification preferences (SDD-009 Milestone B)', async () => {
    expect(await invoke(IPC_CHANNELS.notificationsPreferences)).toEqual({
      ok: true,
      data: { systemNotifications: true, hideContent: false },
    });
    expect(
      await invoke(IPC_CHANNELS.notificationsSetPreferences, {
        systemNotifications: false,
        hideContent: true,
      }),
    ).toEqual({ ok: true, data: { systemNotifications: false, hideContent: true } });
    expect(
      await invoke(IPC_CHANNELS.notificationsSetPreferences, { systemNotifications: false }),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    expect(await invoke(IPC_CHANNELS.notificationsPreferences)).toEqual({
      ok: true,
      data: { systemNotifications: false, hideContent: true },
    });
  });

  it('opens only GitHub and Bitbucket pull request pages (SDD-024 Task 04 Milestone B)', async () => {
    expect(
      await invoke(IPC_CHANNELS.hostingOpenPullRequest, 'https://github.com/acme/api/pull/1'),
    ).toEqual({ ok: true, data: null });
    expect(
      await invoke(
        IPC_CHANNELS.hostingOpenPullRequest,
        'https://bitbucket.org/team/repo/pull-requests/3',
      ),
    ).toEqual({ ok: true, data: null });
    for (const url of [
      'http://github.com/acme/api/pull/1',
      'https://github.com.evil.example/acme',
      'https://user:pass@github.com/acme',
      'https://github.com:8443/acme',
      'file:///etc/passwd',
      'javascript:alert(1)',
      `https://github.com/${'a'.repeat(2100)}`,
    ]) {
      expect(await invoke(IPC_CHANNELS.hostingOpenPullRequest, url)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
    expect(opened).toEqual([
      'https://github.com/acme/api/pull/1',
      'https://bitbucket.org/team/repo/pull-requests/3',
    ]);
    // Nothing read yet in this Engine run, and no network without an account.
    expect(await invoke(IPC_CHANNELS.hostingLastPullRequests)).toEqual({ ok: true, data: null });
    expect(await invoke(IPC_CHANNELS.hostingPullRequests, {})).toMatchObject({
      ok: true,
      data: { pullRequests: [], repositories: [] },
    });
    // The automatic refresh is off by default and accepts only the offered intervals.
    expect(await invoke(IPC_CHANNELS.hostingPullRequestSchedule)).toMatchObject({
      ok: true,
      data: { settings: { autoRefresh: false, intervalMinutes: 15 } },
    });
    expect(
      await invoke(IPC_CHANNELS.hostingSetPullRequestSettings, {
        autoRefresh: true,
        intervalMinutes: 1,
      }),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    expect(
      await invoke(IPC_CHANNELS.hostingSetPullRequestSettings, {
        autoRefresh: true,
        intervalMinutes: 30,
      }),
    ).toMatchObject({ ok: true, data: { settings: { autoRefresh: true, intervalMinutes: 30 } } });
  });

  it('creates a project from a directory chosen in the native picker', async () => {
    const choice = await invoke<DirectoryChoice>(IPC_CHANNELS.chooseDirectory);
    expect(choice).toMatchObject({ ok: true, data: { canceled: false } });
    const inspection = (choice as { data: DirectoryChoice }).data.inspection!;

    const created = await invoke<Project>(IPC_CHANNELS.createProject, {
      name: 'Workspace',
      workspacePath: inspection.inputPath,
    });
    expect(created).toMatchObject({ ok: true, data: { workspacePath: workspace } });
  });

  it('stores notes and reveals only files inside the project of the link', async () => {
    const project = await registerProject();
    writeFileSync(path.join(workspace, 'README.md'), '# W');
    const created = await invoke<{ id: string; revision: number }>(IPC_CHANNELS.notesCreate, {
      projectId: project.id,
      title: 'Decisions',
      content: 'See [readme](atlas:file/README.md)',
    });
    expect(created).toMatchObject({ ok: true, data: { revision: 1 } });
    expect(
      await invoke(IPC_CHANNELS.notesList, { scope: { kind: 'project', projectId: project.id } }),
    ).toMatchObject({ ok: true, data: { counts: { active: 1 }, notes: [{ title: 'Decisions' }] } });

    expect(
      await invoke(IPC_CHANNELS.notesRevealFile, {
        projectId: project.id,
        href: 'atlas:file/README.md',
      }),
    ).toEqual({ ok: true, data: null });
    expect(revealed).toEqual([path.join(realpathSync(workspace), 'README.md')]);
    for (const href of ['atlas:file/../data', 'atlas:file/missing.md', 'atlas:note/x']) {
      expect(
        await invoke(IPC_CHANNELS.notesRevealFile, { projectId: project.id, href }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    }
    expect(revealed).toHaveLength(1);
  });

  it('opens only web and e-mail links of notes outside the app', async () => {
    for (const url of ['https://example.com/a', 'mailto:dev@example.com']) {
      expect(await invoke(IPC_CHANNELS.notesOpenExternal, url)).toEqual({ ok: true, data: null });
    }
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'x']) {
      expect(await invoke(IPC_CHANNELS.notesOpenExternal, url)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
    expect(opened).toEqual(['https://example.com/a', 'mailto:dev@example.com']);
  });

  it('validates background job requests and keeps their settings (SDD-012)', async () => {
    const project = await registerProject();
    for (const input of [
      { type: 'COMMAND', projectId: project.id, command: '' },
      { type: 'COMMAND', projectId: 'not-a-project', command: 'ls' },
      { type: 'COMMAND', projectId: project.id, command: 'ls', timeoutMinutes: 0 },
      { type: 'COMMAND', projectId: project.id, command: 'ls', cwd: '/etc' },
      { type: 'SCRIPT', projectId: project.id, command: 'ls' },
    ]) {
      expect(await invoke(IPC_CHANNELS.jobsCreate, input)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
    expect(
      await invoke(IPC_CHANNELS.jobsCreate, {
        type: 'COMMAND',
        projectId: project.id,
        command: 'git push --force',
      }),
    ).toMatchObject({ ok: false, error: { code: 'JOB_CONFIRMATION_REQUIRED' } });
    expect(await invoke(IPC_CHANNELS.jobsList, {})).toEqual({
      ok: true,
      data: { jobs: [], nextBefore: null },
    });
    expect(await invoke(IPC_CHANNELS.jobsCancel, project.id)).toMatchObject({
      ok: false,
      error: { code: 'JOB_NOT_FOUND' },
    });
    expect(await invoke(IPC_CHANNELS.jobsSummary)).toEqual({
      ok: true,
      data: { running: 0, queued: 0, waitingApproval: 0 },
    });
    expect(await invoke(IPC_CHANNELS.jobsSetSettings, { maxConcurrentJobs: 3 })).toEqual({
      ok: true,
      data: { maxConcurrentJobs: 3, maxJobsPerProject: 1 },
    });
    expect(await invoke(IPC_CHANNELS.jobsSetSettings, { maxConcurrentJobs: 9 })).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(await invoke(IPC_CHANNELS.jobsGetSettings)).toMatchObject({
      data: { maxConcurrentJobs: 3 },
    });
  });

  it('validates Docker requests before any Docker command runs (SDD-013)', async () => {
    const id = 'b0d2b0f1072688cb23d7beb159c6274d422ba483f6bcb0500f5a88b0a1f15cb7';
    for (const [channel, input] of [
      [IPC_CHANNELS.dockerContainers, { context: '--host=tcp://evil' }],
      [IPC_CHANNELS.dockerContainer, { context: 'desktop-linux', containerId: 'redis; rm -rf /' }],
      [IPC_CHANNELS.dockerLifecycle, { context: 'desktop-linux', containerId: id, action: 'kill' }],
      [IPC_CHANNELS.dockerRename, { context: 'desktop-linux', containerId: id, name: '-x' }],
      [IPC_CHANNELS.dockerCreate, { context: 'desktop-linux', image: '--privileged' }],
      [IPC_CHANNELS.dockerCreate, { context: 'desktop-linux', image: 'x', privileged: true }],
      [
        IPC_CHANNELS.dockerCreate,
        { context: 'desktop-linux', image: 'x', binds: [{ source: 'relative', target: '/a' }] },
      ],
      [IPC_CHANNELS.dockerOpenTerminal, { context: 'desktop-linux', containerId: id, user: 'a b' }],
      [IPC_CHANNELS.dockerLogsRead, { sessionId: 'x', after: -1 }],
    ] as const) {
      expect(await invoke(channel, input)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
    // The renderer cannot name another window's subscription.
    expect(await invoke(IPC_CHANNELS.dockerWatch, 'desktop-9-9', true)).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
  });

  it('forwards the Extensions Hub without network or paths, and opens https links only (SDD-015)', async () => {
    expect(await invoke(IPC_CHANNELS.extensionsList, { projectId: null })).toEqual({
      ok: true,
      data: [],
    });
    expect(await invoke(IPC_CHANNELS.extensionsContributions, { projectId: null })).toMatchObject({
      ok: true,
      data: { languages: [], grammars: [], themes: [], iconThemes: [], snippets: [] },
    });
    // Extensions are named by id; anything that looks like a path is refused.
    for (const id of ['../evil', 'acme', 'acme.theme/../../x']) {
      expect(await invoke(IPC_CHANNELS.extensionsUninstall, id)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
    expect(await invoke(IPC_CHANNELS.extensionsUninstall, 'acme.theme')).toMatchObject({
      ok: false,
      error: { code: 'EXTENSION_NOT_INSTALLED' },
    });
    expect(await invoke(IPC_CHANNELS.extensionsOpenLink, 'https://open-vsx.org/x')).toEqual({
      ok: true,
      data: null,
    });
    for (const url of ['http://example.com', 'javascript:alert(1)', 'file:///etc/passwd']) {
      expect(await invoke(IPC_CHANNELS.extensionsOpenLink, url)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
    expect(opened).toEqual(['https://open-vsx.org/x']);
    // The CLI cannot reach extensions at all.
    const dispatcher = createEngineDispatcher(engine);
    await expect(
      dispatcher.call('extensions.list', [{ projectId: null }], 'cli'),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('keeps the debugger Engine-only: no window channel and no CLI access (SDD-016)', async () => {
    expect(Object.keys(IPC_CHANNELS).some((name) => name.startsWith('debug'))).toBe(false);
    const dispatcher = createEngineDispatcher(engine);
    expect(await dispatcher.call('debug.adapters', [], 'desktop')).toEqual([]);
    for (const [method, params] of [
      ['debug.adapters', []],
      ['debug.sessions', ['desktop-1']],
      ['debug.detach', ['desktop-1']],
    ] as const) {
      await expect(dispatcher.call(method, [...params], 'cli')).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    }
  });

  it('runs HTTP requests only with picked files and the window as subscriber (SDD-014)', async () => {
    const server = http.createServer((request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ path: request.url }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ping`;
    try {
      const collection = await invoke<{ id: string }>(IPC_CHANNELS.httpCreateCollection, {
        name: 'API',
        scope: { kind: 'global' },
      });
      const collectionId = (collection as { ok: true; data: { id: string } }).data.id;
      const file = path.join(temp.dir, 'upload.bin');
      writeFileSync(file, 'data');
      const definition = {
        method: 'POST',
        url,
        params: [],
        headers: [],
        body: { type: 'binary', file: { path: file, name: 'upload.bin' }, contentType: null },
        settings: {
          timeoutMs: 5000,
          followRedirects: true,
          maxRedirects: 5,
          verifyTls: true,
          maxResponseBytes: 1024 * 1024,
        },
      };
      const save = { collectionId, folderId: null, name: 'Upload', definition };
      // A path the window made up is refused; the same path chosen in the picker is not.
      expect(await invoke(IPC_CHANNELS.httpSaveRequest, save)).toMatchObject({
        ok: false,
        error: { code: 'HTTP_FILE_UNAUTHORIZED' },
      });
      pickedPath = file;
      expect(await invoke(IPC_CHANNELS.httpChooseFile)).toMatchObject({
        ok: true,
        data: { path: file, name: 'upload.bin' },
      });
      expect(await invoke(IPC_CHANNELS.httpSaveRequest, save)).toMatchObject({ ok: true });

      const executionId = '00000000-0000-4000-8000-0000000000a1';
      const sent = await invoke(IPC_CHANNELS.httpSend, {
        executionId,
        collectionId,
        requestId: null,
        definition,
      });
      expect(sent).toMatchObject({ ok: true, data: { status: 200 } });
      // The destination comes from the save dialog, never from the window.
      savePath = path.join(temp.dir, 'response.json');
      expect(await invoke(IPC_CHANNELS.httpSaveResponse, executionId)).toMatchObject({
        ok: true,
        data: { saved: true },
      });
      expect(JSON.parse(readFileSync(savePath, 'utf8'))).toEqual({ path: '/ping' });
      savePath = null;
      expect(await invoke(IPC_CHANNELS.httpSaveResponse, executionId)).toMatchObject({
        ok: true,
        data: { saved: false },
      });
      expect(await invoke(IPC_CHANNELS.httpSaveResponse, executionId, '/etc/passwd')).toMatchObject(
        {
          ok: false,
          error: { code: 'VALIDATION_FAILED' },
        },
      );

      for (const [channel, input] of [
        [
          IPC_CHANNELS.httpSend,
          {
            executionId,
            collectionId: null,
            requestId: null,
            definition: {
              ...definition,
              headers: [{ name: 'X', value: 'a\r\nHost: evil', enabled: true, secret: false }],
            },
          },
        ],
        [
          IPC_CHANNELS.httpSend,
          {
            executionId,
            collectionId: null,
            requestId: null,
            definition: { ...definition, method: 'CONNECT' },
          },
        ],
        [IPC_CHANNELS.httpReadBody, { executionId: 'not-a-uuid', offset: 0 }],
      ] as const) {
        expect(await invoke(channel, input)).toMatchObject({
          ok: false,
          error: { code: 'VALIDATION_FAILED' },
        });
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('edits project files only inside the project (SDD-011)', async () => {
    const project = await registerProject();
    writeFileSync(path.join(workspace, 'a.ts'), 'export {};\n');
    const read = await invoke<{ version: string }>(IPC_CHANNELS.filesRead, {
      projectId: project.id,
      path: 'a.ts',
    });
    expect(read).toMatchObject({ ok: true, data: { content: 'export {};\n', encoding: 'utf8' } });
    const version = (read as { ok: true; data: { version: string } }).data.version;
    expect(
      await invoke(IPC_CHANNELS.filesWrite, {
        projectId: project.id,
        path: 'a.ts',
        content: 'export const b = 1;\n',
        encoding: 'utf8',
        expectedVersion: version,
      }),
    ).toMatchObject({ ok: true });
    // A stale version never overwrites.
    expect(
      await invoke(IPC_CHANNELS.filesWrite, {
        projectId: project.id,
        path: 'a.ts',
        content: 'stale',
        encoding: 'utf8',
        expectedVersion: version,
      }),
    ).toMatchObject({ ok: false, error: { code: 'FILE_CONFLICT' } });
    for (const bad of ['../data/atlas.db', '/etc/passwd']) {
      expect(
        await invoke(IPC_CHANNELS.filesRead, { projectId: project.id, path: bad }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    }
    // The Trash and the file manager get an absolute path only from the Engine.
    expect(await invoke(IPC_CHANNELS.filesTrash, { projectId: project.id, path: 'a.ts' })).toEqual({
      ok: true,
      data: null,
    });
    expect(trashed).toEqual([path.join(realpathSync(workspace), 'a.ts')]);
    expect(
      await invoke(IPC_CHANNELS.filesTrash, { projectId: project.id, path: '../outside' }),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    expect(
      await invoke(IPC_CHANNELS.filesReveal, { projectId: project.id, path: 'nope' }),
    ).toMatchObject({ ok: false, error: { code: 'FILE_NOT_FOUND' } });
    expect(trashed).toHaveLength(1);
    expect(revealed).toEqual([]);
  });

  it('passes editor state to the main process', async () => {
    expect(await invoke(IPC_CHANNELS.appSetTerminalShortcuts, false)).toEqual({
      ok: true,
      data: null,
    });
    expect(await invoke(IPC_CHANNELS.appSetUnsavedFiles, 2)).toEqual({ ok: true, data: null });
    expect(await invoke(IPC_CHANNELS.appSetUnsavedFiles, -1)).toMatchObject({ ok: false });
    expect(shortcuts).toEqual([false]);
    expect(unsaved).toEqual([2]);
    const project = await registerProject();
    // The window's subscriber id is added by the main process.
    expect(
      await invoke(IPC_CHANNELS.filesWatch, { projectId: project.id, directories: [''] }),
    ).toEqual({ ok: true, data: null });
    expect(
      await invoke(IPC_CHANNELS.filesWatch, 'other-window', { projectId: null, directories: [] }),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  });

  it('reports a cancelled picker', async () => {
    pickedPath = undefined;
    await expect(invoke(IPC_CHANNELS.chooseDirectory)).resolves.toEqual({
      ok: true,
      data: { canceled: true },
    });
  });

  it('rejects paths that were not chosen through the picker', async () => {
    const result = await invoke(IPC_CHANNELS.createProject, {
      name: 'Sneaky',
      workspacePath: workspace,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'PROJECT_PATH_INVALID' } });
    expect(await engine.projects.findAll()).toEqual([]);
  });

  it('adds a Preflight folder only when it was chosen in the picker', async () => {
    const other = path.join(temp.dir, 'other');
    mkdirSync(other);
    expect(await invoke(IPC_CHANNELS.preflightAddFolder, other)).toMatchObject({
      ok: false,
      error: { code: 'PREFLIGHT_UNAUTHORIZED' },
    });
    await invoke(IPC_CHANNELS.chooseDirectory, 'preflight-workspace');
    const added = await invoke<{ id: string; path: string }>(
      IPC_CHANNELS.preflightAddFolder,
      workspace,
    );
    expect(added).toMatchObject({ ok: true, data: { path: workspace, projectId: null } });
    expect(await invoke(IPC_CHANNELS.preflightWorkspaces)).toMatchObject({
      ok: true,
      data: [{ path: workspace }],
    });
    // Configurations are validated in the Engine: a check cannot leave the workspace.
    const id = (added as { data: { id: string } }).data.id;
    const saved = await invoke(IPC_CHANNELS.preflightSaveConfig, id, {
      checks: [
        {
          id: 'x',
          name: 'x',
          type: 'COMMAND',
          category: 'CUSTOM',
          workingDirectory: '../..',
          command: 'true',
          packageManager: null,
          script: null,
          workflowPath: null,
          workflowJob: null,
          act: null,
          required: true,
          enabled: true,
          timeoutSeconds: 60,
          executionTriggers: ['MANUAL'],
          dependsOn: [],
          exclusive: false,
          requiredTools: [],
          env: {},
        },
      ],
      profiles: [],
    });
    expect(saved).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  });

  it('saves text only through the save dialog, with a plain suggested name', async () => {
    expect(await invoke(IPC_CHANNELS.saveText, 'report.md', '# Report')).toEqual({
      ok: true,
      data: { saved: true },
    });
    expect(saved).toEqual([{ suggestedName: 'report.md', text: '# Report' }]);
    for (const name of ['../report.md', '/tmp/report.md', '.hidden', 'a/b.md']) {
      expect(await invoke(IPC_CHANNELS.saveText, name, 'x'), name).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    }
  });

  it('rejects untrusted senders', async () => {
    trusted = false;
    const result = await invoke(IPC_CHANNELS.listProjects);
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
  });

  it('validates payload shape and extra arguments', async () => {
    expect(await invoke(IPC_CHANNELS.getProject, 42)).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(await invoke(IPC_CHANNELS.listProjects, 'extra')).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(
      await invoke(IPC_CHANNELS.createProject, { name: 'x', workspacePath: workspace, id: 'mine' }),
    ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  });

  it('returns user-safe errors without internal details', async () => {
    const result = await invoke(IPC_CHANNELS.getProject, '00000000-0000-4000-8000-000000000000');
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'PROJECT_NOT_FOUND',
        message: 'The project could not be found. It may have been removed.',
        issues: [],
      },
    });
  });

  it('updates metadata without requiring a new directory', async () => {
    await invoke(IPC_CHANNELS.chooseDirectory);
    const created = (await invoke<Project>(IPC_CHANNELS.createProject, {
      name: 'W',
      workspacePath: workspace,
    })) as { ok: true; data: Project };
    const updated = await invoke(IPC_CHANNELS.updateProject, created.data.id, {
      name: 'Renamed',
      tags: ['a'],
    });
    expect(updated).toMatchObject({ ok: true, data: { name: 'Renamed', tags: ['a'] } });
  });

  describe('terminals', () => {
    it('starts terminals only in registered project directories', async () => {
      const project = await registerProject();
      const created = await invoke<TerminalSession>(IPC_CHANNELS.createTerminal, {
        projectId: project.id,
      });
      expect(created).toMatchObject({
        ok: true,
        data: { projectId: project.id, cwd: project.workspacePath, status: 'RUNNING' },
      });

      // A project terminal elsewhere than its folder is refused: the window may only name
      // folders picked in the native dialog, and the Engine only accepts the project's
      // registered worktrees (PLAN-067; worktree terminals open through worktrees.openTerminal).
      expect(
        await invoke(IPC_CHANNELS.createTerminal, { projectId: project.id, cwd: '/etc' }),
      ).toMatchObject({ ok: false, error: { code: 'PROJECT_PATH_INVALID' } });
      expect(
        await invoke(IPC_CHANNELS.createTerminal, {
          projectId: '00000000-0000-4000-8000-000000000000',
        }),
      ).toMatchObject({ ok: false, error: { code: 'PROJECT_NOT_FOUND' } });
      expect(spawner.spawned).toHaveLength(1);
    });

    it('routes input to the PTY and output to the attached view only', async () => {
      const project = await registerProject();
      const created = (await invoke<TerminalSession>(IPC_CHANNELS.createTerminal, {
        projectId: project.id,
      })) as { ok: true; data: TerminalSession };
      const id = created.data.id;

      const attached = await invoke<TerminalAttachment>(
        IPC_CHANNELS.attachTerminal,
        id,
        'v1',
        90,
        20,
      );
      expect(attached).toMatchObject({ ok: true, data: { seq: 0 } });
      expect(spawner.last().resizes).toEqual([[90, 20]]);

      send(IPC_SEND_CHANNELS.writeTerminal, id, 'pwd\r');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(spawner.last().written).toEqual(['pwd\r']);

      spawner.last().emit('output');
      await new Promise((resolve) => setTimeout(resolve, 30));
      const output = events.filter((entry) => entry.event.type === 'output');
      expect(output.map((entry) => entry.subscriberId)).toEqual(['desktop-1-0:v1']);
    });

    it('attaches a following view without resizing the PTY (SDD-028)', async () => {
      const project = await registerProject();
      const created = (await invoke<TerminalSession>(IPC_CHANNELS.createTerminal, {
        projectId: project.id,
      })) as { ok: true; data: TerminalSession };
      const id = created.data.id;
      // An Agents tile follows the session: no size, no resize.
      expect(await invoke(IPC_CHANNELS.attachTerminal, id, 'tile')).toMatchObject({ ok: true });
      expect(forwarded.at(-1)).toEqual({
        method: 'terminals.attach',
        params: [id, 'desktop-1-0:tile'],
      });
      expect(spawner.last().resizes).toEqual([]);
      // A Terminals pane still drives the size, as before.
      expect(await invoke(IPC_CHANNELS.attachTerminal, id, 'pane', 100, 30)).toMatchObject({
        ok: true,
      });
      expect(spawner.last().resizes).toEqual([[100, 30]]);
      // Invalid sizes are still refused before the Engine.
      expect(await invoke(IPC_CHANNELS.attachTerminal, id, 'pane', 0, 30)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
      // Both views receive the output; detaching the tile leaves the pane attached.
      expect(await invoke(IPC_CHANNELS.detachTerminal, id, 'tile')).toMatchObject({ ok: true });
      spawner.last().emit('output');
      await new Promise((resolve) => setTimeout(resolve, 30));
      const output = events.filter((entry) => entry.event.type === 'output');
      expect(output.map((entry) => entry.subscriberId)).toEqual(['desktop-1-0:pane']);
      expect(spawner.last().kills).toEqual([]);
    });

    it('ignores invalid or untrusted fire-and-forget messages', async () => {
      const project = await registerProject();
      const created = (await invoke<TerminalSession>(IPC_CHANNELS.createTerminal, {
        projectId: project.id,
      })) as { ok: true; data: TerminalSession };
      send(IPC_SEND_CHANNELS.writeTerminal, 'not-an-id', 'x');
      send(IPC_SEND_CHANNELS.resizeTerminal, created.data.id, 0, -1);
      trusted = false;
      send(IPC_SEND_CHANNELS.writeTerminal, created.data.id, 'rm -rf /\r');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(spawner.last().written).toEqual([]);
      expect(spawner.last().resizes).toEqual([]);
    });

    it('rejects malformed view identifiers', async () => {
      const project = await registerProject();
      const created = (await invoke<TerminalSession>(IPC_CHANNELS.createTerminal, {
        projectId: project.id,
      })) as { ok: true; data: TerminalSession };
      expect(
        await invoke(IPC_CHANNELS.attachTerminal, created.data.id, 'v1:other', 80, 24),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    });

    it('keeps the terminals of a removed project running, unassociated', async () => {
      const project = await registerProject();
      await invoke(IPC_CHANNELS.createTerminal, { projectId: project.id });
      expect(await invoke(IPC_CHANNELS.removeProject, project.id)).toEqual({
        ok: true,
        data: null,
      });
      expect(await invoke(IPC_CHANNELS.listTerminals)).toMatchObject({
        ok: true,
        data: [{ projectId: null, status: 'RUNNING' }],
      });
      expect(spawner.last().kills).toEqual([]);
    });

    it('accepts standalone directories only when chosen in the picker', async () => {
      const notPicked = await invoke(IPC_CHANNELS.createTerminal, { cwd: workspace });
      expect(notPicked).toMatchObject({ ok: false, error: { code: 'PROJECT_PATH_INVALID' } });

      await invoke(IPC_CHANNELS.chooseDirectory, 'terminal');
      const picked = await invoke<TerminalSession>(IPC_CHANNELS.createTerminal, { cwd: workspace });
      expect(picked).toMatchObject({ ok: true, data: { projectId: null, cwd: workspace } });

      // The default directory follows the same rule.
      pickedPath = path.join(temp.dir, 'data');
      expect(
        await invoke(IPC_CHANNELS.setTerminalPreferences, { defaultWorkingDirectory: '/etc' }),
      ).toMatchObject({ ok: false, error: { code: 'PROJECT_PATH_INVALID' } });
      expect(await invoke(IPC_CHANNELS.createTerminal, {})).toMatchObject({ ok: true });
    });

    it('manages groups and moves terminals without restarting them', async () => {
      const group = (await invoke<{ id: string }>(IPC_CHANNELS.createGroup, 'Dev')) as {
        ok: true;
        data: { id: string };
      };
      const project = await registerProject();
      const created = (await invoke<TerminalSession>(IPC_CHANNELS.createTerminal, {
        projectId: project.id,
      })) as { ok: true; data: TerminalSession };
      const moved = await invoke<TerminalSession>(
        IPC_CHANNELS.moveTerminal,
        created.data.id,
        group.data.id,
        0,
      );
      expect(moved).toMatchObject({
        ok: true,
        data: { groupId: group.data.id, pid: created.data.pid },
      });
      expect(spawner.spawned).toHaveLength(1);

      expect(await invoke(IPC_CHANNELS.renameTerminal, created.data.id, null)).toMatchObject({
        ok: true,
        data: { customTitle: null },
      });
      expect(
        await invoke(IPC_CHANNELS.deleteGroup, group.data.id, { terminateTerminals: false }),
      ).toEqual({ ok: true, data: null });
      expect(await invoke(IPC_CHANNELS.listGroups)).toEqual({ ok: true, data: [] });
      expect(await invoke(IPC_CHANNELS.createGroup, '')).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    });

    it('copies text to the clipboard through the main process', async () => {
      copied = [];
      expect(await invoke(IPC_CHANNELS.copyText, 'CONFLICT (content)')).toEqual({
        ok: true,
        data: null,
      });
      expect(copied).toEqual(['CONFLICT (content)']);
      expect(await invoke(IPC_CHANNELS.copyText, 'picked', 'selection')).toEqual({
        ok: true,
        data: null,
      });
      expect(copied).toEqual(['CONFLICT (content)', 'selection:picked']);
      expect(await invoke(IPC_CHANNELS.copyText, 42)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
      expect(await invoke(IPC_CHANNELS.copyText, 'x', 'find')).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    });

    it('reads clipboard text through the main process', async () => {
      expect(await invoke(IPC_CHANNELS.readText)).toEqual({ ok: true, data: 'clipboard text' });
      expect(await invoke(IPC_CHANNELS.readText, 'selection')).toEqual({
        ok: true,
        data: 'primary text',
      });
      expect(await invoke(IPC_CHANNELS.readText, 'files')).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
      trusted = false;
      expect(await invoke(IPC_CHANNELS.readText)).toMatchObject({ ok: false });
    });

    it('exposes application information from the main process', async () => {
      expect(await invoke(IPC_CHANNELS.appInfo)).toEqual({
        ok: true,
        data: { desktopVersion: '0.4.0' },
      });
    });
  });

  describe('git workflow', () => {
    const gitRepository = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
      writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    };

    it('rejects Git workflow methods from CLI clients and untrusted renderer frames', async () => {
      const dispatcher = createEngineDispatcher(engine);
      for (const method of [
        'git.commit',
        'git.commitContext',
        'git.getProjectSettings',
        'git.setProjectSettings',
      ]) {
        await expect(dispatcher.call(method, [], 'cli')).rejects.toMatchObject({
          code: 'VALIDATION_FAILED',
        });
      }
      trusted = false;
      expect(await invoke(IPC_CHANNELS.gitCommitContext, workspace)).toMatchObject({
        ok: false,
        error: { code: 'INTERNAL_ERROR' },
      });
    });

    it('only accepts repositories resolved from projects or terminals', async () => {
      gitRepository(workspace);
      const outsider = path.join(temp.dir, 'outsider');
      gitRepository(outsider);
      // Not registered: refused even though it is a valid repository.
      expect(await invoke(IPC_CHANNELS.gitWorkingTree, outsider)).toMatchObject({
        ok: false,
        error: { code: 'GIT_REPOSITORY_UNAVAILABLE' },
      });

      const project = await registerProject();
      const repositories = await invoke<GitRepositoryEntry[]>(IPC_CHANNELS.gitRepositories);
      expect(repositories).toMatchObject({
        ok: true,
        data: [{ repositoryRoot: workspace, projectIds: [project.id], terminalIds: [] }],
      });
      const tree = await invoke<GitWorkingTree>(IPC_CHANNELS.gitWorkingTree, workspace);
      expect(tree).toMatchObject({
        ok: true,
        data: { files: [{ path: 'a.txt', unstaged: 'untracked' }] },
      });
      expect(await invoke(IPC_CHANNELS.gitWorkingTree, outsider)).toMatchObject({ ok: false });

      // Removing the project revokes access immediately.
      await invoke(IPC_CHANNELS.removeProject, project.id);
      expect(await invoke(IPC_CHANNELS.gitWorkingTree, workspace)).toMatchObject({
        ok: false,
        error: { code: 'GIT_REPOSITORY_UNAVAILABLE' },
      });
    });

    it('stores per-project commit settings and removes them with the project', async () => {
      gitRepository(workspace);
      const project = await registerProject();
      const defaults = await invoke<ProjectGitSettings>(
        IPC_CHANNELS.gitGetProjectSettings,
        project.id,
      );
      expect(defaults).toEqual({
        ok: true,
        data: { enforceConventionalCommits: true, preCommitSteps: [] },
      });

      const step = {
        name: 'Tests',
        command: 'npm run test',
        mode: 'complete',
        timeoutSeconds: 600,
        readyAfterSeconds: 15,
        readyText: null,
      };
      const saved = await invoke<ProjectGitSettings>(
        IPC_CHANNELS.gitSetProjectSettings,
        project.id,
        {
          enforceConventionalCommits: false,
          preCommitSteps: [step],
        },
      );
      expect(saved).toMatchObject({ ok: true, data: { enforceConventionalCommits: false } });
      for (const invalid of [
        { enforceConventionalCommits: true, preCommitSteps: Array.from({ length: 6 }, () => step) },
        { enforceConventionalCommits: true, preCommitSteps: [{ ...step, command: 'a\nb' }] },
        { enforceConventionalCommits: true, preCommitSteps: [{ ...step, mode: 'shell' }] },
      ]) {
        expect(await invoke(IPC_CHANNELS.gitSetProjectSettings, project.id, invalid)).toMatchObject(
          { ok: false, error: { code: 'VALIDATION_FAILED' } },
        );
      }

      const context = await invoke<GitCommitContext>(IPC_CHANNELS.gitCommitContext, workspace);
      expect(context).toMatchObject({
        ok: true,
        data: { projects: [{ id: project.id, settings: { preCommitSteps: [step] } }] },
      });
      // A project that is not part of the repository is refused for commits.
      expect(
        await invoke(IPC_CHANNELS.gitCommit, {
          repositoryRoot: workspace,
          message: 'docs: x',
          stage: ['a.txt'],
          unstage: [],
          expectedFingerprint: '0'.repeat(64),
          push: false,
          projectId: '00000000-0000-4000-8000-000000000000',
        }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });

      await invoke(IPC_CHANNELS.removeProject, project.id);
      expect(await engine.projectGitSettings.get(project.id)).toEqual({
        enforceConventionalCommits: true,
        preCommitSteps: [],
      });
    });

    it('flags unreadable stored preferences and commit settings without changing them', async () => {
      gitRepository(workspace);
      const project = await registerProject();
      // Stored values that no longer match the contract, as left by a broken edit.
      const db = new DatabaseSync(path.join(temp.dir, 'data', 'atlas.db'));
      const store = db.prepare('INSERT INTO application_settings (key, value) VALUES (?, ?)');
      store.run('git.preferences', '{"headerMaxLength":"short"}');
      store.run(`git.project.${project.id}`, '{"preCommitSteps":"npm test"}');
      db.close();

      expect(await invoke(IPC_CHANNELS.gitGetPreferences)).toEqual({
        ok: true,
        data: { ...DEFAULT_GIT_PREFERENCES, invalid: true },
      });
      expect(await invoke(IPC_CHANNELS.gitGetProjectSettings, project.id)).toEqual({
        ok: true,
        data: { ...DEFAULT_PROJECT_GIT_SETTINGS, settingsInvalid: true },
      });

      // Saving replaces them; readable values carry no flag.
      await invoke(IPC_CHANNELS.gitSetPreferences, { requireScope: true });
      await invoke(IPC_CHANNELS.gitSetProjectSettings, project.id, DEFAULT_PROJECT_GIT_SETTINGS);
      expect(await invoke(IPC_CHANNELS.gitGetPreferences)).toEqual({
        ok: true,
        data: { ...DEFAULT_GIT_PREFERENCES, requireScope: true },
      });
      expect(await invoke(IPC_CHANNELS.gitGetProjectSettings, project.id)).toEqual({
        ok: true,
        data: DEFAULT_PROJECT_GIT_SETTINGS,
      });
    });

    it('includes newly registered projects in a previously discovered repository', async () => {
      gitRepository(workspace);
      const first = await registerProject();
      await invoke(IPC_CHANNELS.gitRepositories);
      const nested = path.join(workspace, 'nested');
      mkdirSync(nested);
      const second = await engine.projects.create({ workspacePath: nested, name: 'Nested' });
      await engine.projectGitSettings.set(second.id, {
        enforceConventionalCommits: false,
        preCommitSteps: [],
      });
      const context = await invoke<GitCommitContext>(IPC_CHANNELS.gitCommitContext, workspace);
      expect(context.ok).toBe(true);
      if (!context.ok) throw new Error('Commit context failed');
      expect(context.data.projects.map((project) => project.id).sort()).toEqual(
        [first.id, second.id].sort(),
      );
      await expect(engine.gitCommitChecks(workspace)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      expect(await engine.gitCommitChecks(workspace, second.id)).toMatchObject({
        enforceConventionalCommits: false,
        cwd: nested,
      });
    });

    it('validates Git payloads and reports operations as events', async () => {
      gitRepository(workspace);
      await registerProject();
      for (const paths of [['../escape'], ['/etc/passwd'], []]) {
        expect(
          await invoke(IPC_CHANNELS.gitStage, { repositoryRoot: workspace, paths }),
        ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      }
      expect(
        await invoke(IPC_CHANNELS.gitPush, { repositoryRoot: workspace, force: true }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      for (const commits of [[], ['HEAD'], ['abc']]) {
        expect(
          await invoke(IPC_CHANNELS.gitCherryPick, {
            repositoryRoot: workspace,
            branch: 'main',
            commits,
            recordOrigin: true,
          }),
        ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      }
      expect(
        await invoke(IPC_CHANNELS.gitCherryPickPreview, {
          repositoryRoot: path.join(temp.dir, 'elsewhere'),
          branch: 'main',
        }),
      ).toMatchObject({ ok: false });

      const staged = await invoke<GitOperation>(IPC_CHANNELS.gitStage, {
        repositoryRoot: workspace,
        paths: ['a.txt'],
      });
      expect(staged).toMatchObject({ ok: true, data: { kind: 'stage', status: 'succeeded' } });
      const kinds = events.map(({ event }) => event.type);
      expect(kinds).toContain('git-operation');
      expect(kinds).toContain('git');

      // The operation stays in the persistent log with the Git commands it ran.
      const okStaged = staged as { ok: true; data: GitOperation };
      const log = await invoke<{ operations: { id: string; commandCount: number }[] }>(
        IPC_CHANNELS.gitOperationLog,
        { repositoryRoot: workspace },
      );
      expect(log).toMatchObject({ ok: true, data: { operations: [{ id: okStaged.data.id }] } });
      expect(await invoke(IPC_CHANNELS.gitOperationDetails, okStaged.data.id)).toMatchObject({
        ok: true,
        data: {
          operation: { kind: 'stage' },
          commands: expect.arrayContaining([expect.objectContaining({ outcome: 'succeeded' })]),
        },
      });
      expect(await invoke(IPC_CHANNELS.gitOperationLog, { limit: 0 })).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
      expect(await invoke(IPC_CHANNELS.gitOperationDetails, 'not-an-id')).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
      expect(await invoke(IPC_CHANNELS.gitReflog, { repositoryRoot: workspace })).toMatchObject({
        ok: true,
      });
      expect(
        await invoke(IPC_CHANNELS.gitReflog, { repositoryRoot: path.join(temp.dir, 'outsider') }),
      ).toMatchObject({ ok: false });
      expect(await invoke(IPC_CHANNELS.gitSetLogSettings, { retentionDays: 0 })).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
      expect(await invoke(IPC_CHANNELS.gitLogSettings)).toMatchObject({
        ok: true,
        data: { retentionDays: 90, maxOperations: 5000 },
      });
    });
  });

  describe('shared context', () => {
    it('scopes context to authorized targets and starts AI sessions in terminals', async () => {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
      const project = await registerProject();
      const target = { projectId: project.id };
      const recorded = await invoke(IPC_CHANNELS.contextRecord, {
        target,
        scope: 'project',
        category: 'architecture',
        title: 'Hexagonal',
        body: 'Ports in core',
      });
      expect(recorded).toMatchObject({
        ok: true,
        data: { title: 'Hexagonal', verification: 'user' },
      });
      expect(await invoke(IPC_CHANNELS.contextList, { target })).toMatchObject({
        ok: true,
        data: [{ title: 'Hexagonal' }],
      });

      const outsider = path.join(temp.dir, 'outsider');
      mkdirSync(outsider);
      execFileSync('git', ['init', '-q'], { cwd: outsider });
      expect(
        await invoke(IPC_CHANNELS.contextList, { target: { workspacePath: outsider } }),
      ).toMatchObject({ ok: false, error: { code: 'GIT_REPOSITORY_UNAVAILABLE' } });

      expect(
        await invoke(IPC_CHANNELS.aiStart, { provider: 'gpt', target, includeContext: false }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      const started = await invoke<{ terminalId: string; prompt: string | null }>(
        IPC_CHANNELS.aiStart,
        { provider: 'codex', target, includeContext: true },
      );
      expect(started).toMatchObject({ ok: true });
      const data = (started as { ok: true; data: { terminalId: string; prompt: string } }).data;
      expect(data.prompt).toContain('Hexagonal');
      expect(spawner.last().written.join('')).toMatch(/^codex "\$\(cat '.+\.md'\)"\r$/);
      expect(await invoke(IPC_CHANNELS.contextSessionForTerminal, data.terminalId)).toMatchObject({
        ok: true,
        data: { provider: 'codex', captureMode: 'managed' },
      });
    });

    it('reports health, reconciles and stores context budgets', async () => {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
      const project = await registerProject();
      const target = { projectId: project.id };
      expect(await invoke(IPC_CHANNELS.contextHealth, target)).toMatchObject({
        ok: true,
        data: { lastReconciliation: null, totals: { activeEntries: 0 } },
      });
      expect(await invoke(IPC_CHANNELS.contextReconcile, target)).toMatchObject({
        ok: true,
        data: { lastReconciliation: { stale: 0 } },
      });
      expect(
        await invoke(IPC_CHANNELS.contextHealth, { workspacePath: path.join(temp.dir, 'nope') }),
      ).toMatchObject({ ok: false });

      expect(await invoke(IPC_CHANNELS.contextBudgets)).toMatchObject({
        ok: true,
        data: { defaultTokens: 6000 },
      });
      expect(await invoke(IPC_CHANNELS.contextSetBudgets, { defaultTokens: 100 })).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
      expect(await invoke(IPC_CHANNELS.contextSetBudgets, { roles: { qa: 2000 } })).toMatchObject({
        ok: true,
        data: { defaultTokens: 6000, roles: { qa: 2000 } },
      });
      expect(
        await invoke(IPC_CHANNELS.contextBundle, { target, agentRole: 'qa', excludeIds: ['x'] }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      expect(await invoke(IPC_CHANNELS.contextBundle, { target, agentRole: 'qa' })).toMatchObject({
        ok: true,
        data: { budgetTokens: 2000, budgetSource: 'role' },
      });
    });

    it('validates project AI configuration changes', async () => {
      const project = await registerProject();
      expect(await invoke(IPC_CHANNELS.contextProjectConfig, project.id)).toMatchObject({
        ok: true,
        data: { config: { keepContext: false, atlasEnabled: false } },
      });
      expect(
        await invoke(IPC_CHANNELS.contextSetProjectConfig, project.id, { keepContext: 'yes' }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      expect(
        await invoke(IPC_CHANNELS.contextSetProjectConfig, project.id, { context: { file: '/x' } }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      expect(
        await invoke(IPC_CHANNELS.contextSetProjectConfig, '../escape', { keepContext: true }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      expect(
        await invoke(IPC_CHANNELS.contextSetProjectConfig, project.id, { atlasEnabled: true }),
      ).toMatchObject({ ok: true, data: { config: { atlasEnabled: true } } });
    });
  });

  describe('skills', () => {
    const skillDir = (name: string) => {
      const dir = path.join(temp.dir, 'skills', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n`);
      return dir;
    };

    it('reads only folders chosen in the picker or inside an added source', async () => {
      const dir = skillDir('helper');
      expect(await invoke(IPC_CHANNELS.skillsInspect, dir)).toMatchObject({
        ok: false,
        error: { code: 'SKILL_SOURCE_UNAUTHORIZED' },
      });
      expect(
        await invoke(IPC_CHANNELS.skillsAddSource, { path: path.dirname(dir), kind: 'path' }),
      ).toMatchObject({ ok: false, error: { code: 'SKILL_SOURCE_UNAUTHORIZED' } });
      // The renderer cannot claim the folder was picked.
      expect(await invoke(IPC_CHANNELS.skillsInspect, dir, true)).toMatchObject({ ok: false });

      pickedPath = path.dirname(dir);
      await invoke(IPC_CHANNELS.chooseDirectory, 'skill');
      expect(
        await invoke(IPC_CHANNELS.skillsAddSource, { path: path.dirname(dir), kind: 'path' }),
      ).toMatchObject({ ok: true });
      const preview = await invoke<{ contentHash: string }>(IPC_CHANNELS.skillsInspect, dir);
      expect(preview).toMatchObject({ ok: true, data: { name: 'helper' } });
      const { contentHash } = (preview as { ok: true; data: { contentHash: string } }).data;
      expect(
        await invoke(IPC_CHANNELS.skillsImport, { path: dir, confirm: false, contentHash }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      expect(
        await invoke(IPC_CHANNELS.skillsImport, { path: dir, confirm: true, contentHash }),
      ).toMatchObject({ ok: true, data: { name: 'helper', enabled: false } });
      expect(await invoke(IPC_CHANNELS.skillsList)).toMatchObject({
        ok: true,
        data: [{ name: 'helper' }],
      });
    });

    it('accepts sync folders only when picked or suggested, and validates rules', async () => {
      expect(
        await invoke(IPC_CHANNELS.skillsSetSyncTargets, { codex: path.join(temp.dir, 'anywhere') }),
      ).toMatchObject({ ok: false, error: { code: 'SKILL_SOURCE_UNAUTHORIZED' } });
      const chosen = path.join(temp.dir, 'chosen');
      mkdirSync(chosen);
      pickedPath = chosen;
      await invoke(IPC_CHANNELS.chooseDirectory, 'skill');
      expect(await invoke(IPC_CHANNELS.skillsSetSyncTargets, { codex: chosen })).toMatchObject({
        ok: true,
        data: { codex: chosen, claude: null },
      });
      const skill = await invoke<{ id: string }>(IPC_CHANNELS.skillsCreateFromTemplate, {
        templateId: 'code-review',
        name: 'review',
      });
      const id = (skill as { ok: true; data: { id: string } }).data.id;
      expect(
        await invoke(IPC_CHANNELS.skillsAssign, {
          skillId: id,
          scope: 'role',
          target: 'boss',
          effect: 'enable',
        }),
      ).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      expect(
        await invoke(IPC_CHANNELS.skillsAssign, {
          skillId: id,
          scope: 'provider',
          target: 'codex',
          effect: 'enable',
        }),
      ).toMatchObject({ ok: true });
      expect(await invoke(IPC_CHANNELS.skillsResolve, { provider: 'codex' })).toMatchObject({
        ok: true,
        data: [{ active: true, layer: 'provider' }],
      });
      expect(
        await invoke(IPC_CHANNELS.skillsReadFile, { skillId: id, sequence: 1, path: '../x' }),
      ).toMatchObject({ ok: false, error: { code: 'SKILL_NOT_FOUND' } });
    });
  });

  describe('sessions', () => {
    it('accepts session workspaces only when chosen in the picker', async () => {
      const sneaky = await invoke(IPC_CHANNELS.createSession, {
        name: 'S',
        objective: 'x',
        workspacePath: workspace,
      });
      expect(sneaky).toMatchObject({ ok: false, error: { code: 'PROJECT_PATH_INVALID' } });

      await invoke(IPC_CHANNELS.chooseDirectory, 'session');
      const created = await invoke<AtlasSession>(IPC_CHANNELS.createSession, {
        name: 'S',
        objective: 'x',
        workspacePath: workspace,
      });
      expect(created).toMatchObject({ ok: true, data: { workspacePath: workspace } });
      const id = (created as { data: AtlasSession }).data.id;

      const edited = await invoke(IPC_CHANNELS.updateSession, id, {
        workspacePath: path.join(temp.dir, 'other'),
      });
      expect(edited).toMatchObject({ ok: false, error: { code: 'PROJECT_PATH_INVALID' } });
    });

    it('runs lifecycle actions and validates them', async () => {
      const project = await registerProject();
      const created = (await invoke<AtlasSession>(IPC_CHANNELS.createSession, {
        name: 'S',
        objective: 'x',
        projectId: project.id,
      })) as { data: AtlasSession };
      const id = created.data.id;
      expect(await invoke(IPC_CHANNELS.performSessionAction, id, 'complete')).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
      expect(await invoke(IPC_CHANNELS.performSessionAction, id, 'start')).toMatchObject({
        ok: false,
        error: { code: 'SESSION_TRANSITION_INVALID' },
      });
      await invoke(IPC_CHANNELS.performSessionAction, id, 'markReady');
      expect(await invoke(IPC_CHANNELS.performSessionAction, id, 'start')).toMatchObject({
        ok: true,
        data: { status: 'WAITING_EXECUTOR' },
      });
      const task = await invoke(IPC_CHANNELS.addSessionTask, id, { title: 'Plan' });
      expect(task).toMatchObject({ ok: true, data: { status: 'PENDING' } });
      const details = (await invoke<AtlasSessionDetails>(IPC_CHANNELS.getSession, id)) as {
        data: AtlasSessionDetails;
      };
      expect(details.data).toMatchObject({
        executing: false,
        workspace: { kind: 'project', projectId: project.id },
        availableActions: ['pause', 'cancel'],
      });
      expect(await invoke(IPC_CHANNELS.getSession, 'x', 'extra')).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    });
  });
});
