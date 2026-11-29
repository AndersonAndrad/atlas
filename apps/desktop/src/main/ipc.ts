import path from 'node:path';
import {
  AtlasSessionIdSchema,
  CreateProjectInputSchema,
  CreateSessionInputSchema,
  ListSessionsInputSchema,
  SessionActionSchema,
  SessionTaskIdSchema,
  UpdateSessionInputSchema,
  CreateTerminalInputSchema,
  GitCommitInputSchema,
  GitCreateBranchInputSchema,
  GitDiffInputSchema,
  GitFetchInputSchema,
  GitCherryPickInputSchema,
  GitMergeInputSchema,
  RunPreCommitStepSchema,
  GitOperationIdSchema,
  GitOperationLogQuerySchema,
  GitReflogInputSchema,
  GitCommitFilesInputSchema,
  UpdateGitOperationLogSettingsSchema,
  GitPathsInputSchema,
  GitPullInputSchema,
  PendingCommitsSkipSchema,
  SetGlobalGitIdentitySchema,
  SetProjectGitIdentitySchema,
  GitPushInputSchema,
  GitRenameBranchInputSchema,
  GitRepositoryRootSchema,
  GitSwitchBranchInputSchema,
  UpdateGitPreferencesSchema,
  ProjectGitSettingsSchema,
  ENGINE_METHOD_PARAMS,
  CLIPBOARD_TARGETS,
  IPC_CHANNELS,
  IPC_SEND_CHANNELS,
  type EngineMethod,
  TERMINAL_VIEW_ID_PATTERN,
  ProjectIdSchema,
  TerminalColumnsSchema,
  TerminalIdSchema,
  TerminalInputDataSchema,
  TerminalRowsSchema,
  TerminalCustomTitleSchema,
  TerminalGroupIdSchema,
  TerminalGroupNameSchema,
  TerminalWorkspaceKeySchema,
  UpdateTerminalPreferencesSchema,
  UpdateProjectInputSchema,
  parseInput,
  AddSkillSourceSchema,
  AddUsageProfileSchema,
  ImportSkillCollectionSchema,
  ImportSkillSchema,
  InspectSkillSchema,
  SkillSyncTargetsSchema,
  type AddSkillSourceInput,
  type AddUsageProfileInput,
  type ImportSkillCollectionInput,
  type ImportSkillInput,
  type AppInfo,
  type ClipboardTarget,
  type DirectoryChoice,
  type IpcResult,
  type RevealNoteFileInput,
  FileRefSchema,
  WatchFilesSchema,
  OpenContainerLogsSchema,
  type OpenContainerLogsInput,
  HostingAccountIdSchema,
  HostingWebUrlSchema,
  AppBuildIdSchema,
  EXPO_TOKEN_CREDENTIAL_ID,
  ExpoTokenSchema,
  ListAppBuildsSchema,
  AppBuildsOverviewSchema,
  SetAppBuildValidationSchema,
  StartAppBuildSchema,
  SaveHostingCredentialSchema,
  type HostingCredentialStoreStatus,
  type SaveHostingCredentialInput,
  HttpExecutionIdSchema,
  SaveHttpRequestSchema,
  SendHttpRequestSchema,
  type SaveHttpRequestInput,
  type SendHttpRequestInput,
  type FileRef,
  type WatchFilesInput,
} from '@atlas/contracts';
import { AtlasError, describeError, toSerializedError, type Logger } from '@atlas/shared';
import type {
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  OpenDialogOptions,
  OpenDialogReturnValue,
} from 'electron';
import { z } from 'zod';
import type { EngineCaller } from './engine-client';

export interface IpcDependencies {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler' | 'on' | 'removeAllListeners'>;
  engine: EngineCaller;
  logger: Logger;
  /** Returns true when the event comes from a trusted ATLAS window and frame. */
  isTrustedSender: (event: IpcMainInvokeEvent | IpcMainEvent) => boolean;
  showOpenDialog: (options: OpenDialogOptions) => Promise<OpenDialogReturnValue>;
  /**
   * Identifies the current renderer document; terminal views subscribe as
   * `<subscriberId>:<viewId>`. It changes when the renderer reloads, so views
   * of a previous document never receive output.
   */
  subscriberId: () => string;
  /** Version and environment details assembled by the main process. */
  appInfo: () => Promise<AppInfo>;
  /** Writes plain text to the system clipboard. */
  writeClipboard: (text: string, target: ClipboardTarget) => Promise<void>;
  /** Reads plain text from the system clipboard. */
  readClipboard: (target: ClipboardTarget) => Promise<string>;
  /**
   * Shows the native save dialog and writes `text` to the chosen file; false when
   * cancelled. Only the user's choice in the dialog decides where the file goes.
   */
  saveTextFile: (suggestedName: string, text: string) => Promise<boolean>;
  /**
   * Shows the native save dialog and returns the chosen path, or null when cancelled.
   * Used for files the Engine writes, such as a downloaded HTTP response.
   */
  chooseSavePath: (suggestedName: string) => Promise<string | null>;
  /** Shows a file in the system file manager without opening it (SDD-010 FR-1006). */
  revealPath: (absolutePath: string) => void;
  /** Opens an http(s) or mailto URL with the system handler. */
  openExternal: (url: string) => Promise<void>;
  /** Moves a file or folder to the system Trash (SDD-011, PLAN-033 Q2). */
  trashPath: (absolutePath: string) => Promise<void>;
  /** Enables or disables the terminal menu shortcuts (PLAN-033 R1). */
  setTerminalShortcuts: (enabled: boolean) => void;
  /** Editor tabs with unsaved changes, so quitting or closing the window asks first. */
  setUnsavedFiles: (count: number) => void;
  /** Encrypted hosting tokens (SDD-024 Task 04); plain tokens only go to the Engine host. */
  hostingVault: {
    status(): HostingCredentialStoreStatus;
    save(accountId: string, token: string): Promise<void>;
    remove(accountId: string): Promise<void>;
  };
  /** Hands a hosting token to the Engine host over its private port; null removes it. */
  setHostingCredential: (accountId: string, token: string | null) => Promise<void>;
}

const NoArgs = z.tuple([]);
/** Links of notes that may leave the app: web pages and e-mail only (SDD-010 §9). */
export const ExternalUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      return ['http:', 'https:', 'mailto:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, 'Only web and e-mail links can be opened.');
/** Links shown for an extension (homepage, repository): https web pages only. */
/** Pages and artifacts of expo.dev, the only addresses App Builds opens (PLAN-069). */
export const ExpoPageSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        url.username === '' &&
        (url.hostname === 'expo.dev' || url.hostname.endsWith('.expo.dev'))
      );
    } catch {
      return false;
    }
  }, 'Only expo.dev pages can be opened.');

/** A plain file name suggested to the save dialog. */
const AppBuildFileNameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9._ -]+$/, 'Invalid file name.');

export const ExtensionLinkSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Only https links can be opened.');
const IdArgs = z.tuple([ProjectIdSchema]);
const PositionSchema = z.number().int().min(0).max(10_000);
const DIRECTORY_PURPOSES = [
  'project',
  'terminal',
  'default-directory',
  'session',
  'skill',
  'usage-profile',
  'preflight-workspace',
] as const;
type DirectoryPurpose = (typeof DIRECTORY_PURPOSES)[number];
const ChoosePurposeArgs = z.union([z.tuple([]), z.tuple([z.enum(DIRECTORY_PURPOSES)])]);
const DIALOG_TITLES: Record<DirectoryPurpose, string> = {
  project: 'Select project directory',
  terminal: 'Open terminal in folder',
  'default-directory': 'Select default terminal directory',
  session: 'Select session workspace',
  skill: 'Select a skill folder or a folder of skills',
  'usage-profile': 'Select a Claude Code or Codex configuration folder',
  'preflight-workspace': 'Select a folder to validate with Preflight',
};
const TerminalArgs = z.tuple([TerminalIdSchema]);
const SessionArgs = z.tuple([AtlasSessionIdSchema]);
const SessionTaskArgs = z.tuple([AtlasSessionIdSchema, SessionTaskIdSchema]);
const ViewIdSchema = z.string().regex(TERMINAL_VIEW_ID_PATTERN, 'Invalid view identifier.');

/**
 * Registers the narrowly scoped IPC surface used by the renderer.
 * Every payload is validated here, independently of renderer-side validation,
 * and again by the Engine.
 */
export function registerIpcHandlers(deps: IpcDependencies): () => void {
  const { engine, logger } = deps;
  // Output subscribers are scoped to the current renderer document and one view.
  const viewSubscriber = (viewId: string) => `${deps.subscriberId()}:${viewId}`;
  // Paths the user picked through the native dialog. Renderer-supplied paths
  // are accepted only if they came from this set (SDD-001 FR-002).
  const pickedPaths = new Set<string>();

  const assertPicked = (workspacePath: string | undefined) => {
    if (workspacePath !== undefined && !pickedPaths.has(workspacePath)) {
      throw new AtlasError('PROJECT_PATH_INVALID', 'Path was not selected through the picker.', {
        details: { reason: 'path-not-picked' },
      });
    }
  };

  const handle = <T>(
    channel: string,
    argsSchema: z.ZodType<unknown[]>,
    run: (args: unknown[]) => Promise<T>,
  ) => {
    deps.ipcMain.handle(channel, async (event, ...rawArgs): Promise<IpcResult<T>> => {
      try {
        if (!deps.isTrustedSender(event)) {
          logger.warn('Rejected IPC call from untrusted sender', { channel });
          throw new AtlasError('INTERNAL_ERROR', 'Untrusted IPC sender.');
        }
        const args = parseInput(argsSchema, rawArgs);
        return { ok: true, data: await run(args) };
      } catch (error) {
        const serialized = toSerializedError(error);
        const level =
          serialized.code === 'INTERNAL_ERROR' || serialized.code === 'PROJECT_PERSISTENCE_ERROR'
            ? 'error'
            : 'info';
        logger[level]('IPC request failed', { channel, error: describeError(error) });
        return { ok: false, error: serialized };
      }
    });
  };

  /** Fire-and-forget channel: failures are logged, never echoed to the renderer. */
  const on = (
    channel: string,
    argsSchema: z.ZodType<unknown[]>,
    run: (args: unknown[]) => Promise<unknown>,
  ) => {
    deps.ipcMain.on(channel, (event, ...rawArgs) => {
      if (!deps.isTrustedSender(event)) {
        logger.warn('Rejected IPC message from untrusted sender', { channel });
        return;
      }
      const parsed = argsSchema.safeParse(rawArgs);
      if (!parsed.success) {
        logger.warn('Rejected invalid IPC message', { channel });
        return;
      }
      run(parsed.data).catch((error: unknown) => {
        const code = toSerializedError(error).code;
        // Input racing with a process exit is expected and not worth an error.
        const level =
          code === 'TERMINAL_NOT_RUNNING' || code === 'TERMINAL_NOT_FOUND' ? 'debug' : 'warn';
        logger[level]('IPC message failed', { channel, error: describeError(error) });
      });
    });
  };

  // Projects (SDD-001)
  handle(IPC_CHANNELS.listProjects, NoArgs, () => engine.call('projects.list'));
  handle(IPC_CHANNELS.getProject, IdArgs, ([id]) => engine.call('projects.get', id as string));
  handle(IPC_CHANNELS.createProject, z.tuple([z.unknown()]), async ([rawInput]) => {
    const input = parseInput(CreateProjectInputSchema, rawInput);
    assertPicked(input.workspacePath);
    return engine.call('projects.create', input);
  });
  handle(IPC_CHANNELS.updateProject, z.tuple([ProjectIdSchema, z.unknown()]), async ([id, raw]) => {
    const input = parseInput(UpdateProjectInputSchema, raw);
    assertPicked(input.workspacePath);
    return engine.call('projects.update', id as string, input);
  });
  handle(IPC_CHANNELS.removeProject, IdArgs, ([id]) =>
    engine.call('projects.remove', id as string),
  );
  handle(IPC_CHANNELS.selectProject, IdArgs, ([id]) =>
    engine.call('projects.select', id as string),
  );
  handle(IPC_CHANNELS.getSelectedProject, NoArgs, () => engine.call('projects.getSelected'));
  handle(
    IPC_CHANNELS.chooseDirectory,
    ChoosePurposeArgs,
    async ([purpose]): Promise<DirectoryChoice> => {
      const result = await deps.showOpenDialog({
        title: DIALOG_TITLES[(purpose as DirectoryPurpose | undefined) ?? 'project'],
        buttonLabel: 'Select',
        properties: ['openDirectory', 'createDirectory'],
      });
      const selected = result.filePaths[0];
      if (result.canceled || selected === undefined) {
        return { canceled: true };
      }
      const inspection = await engine.call('projects.inspectPath', selected);
      pickedPaths.add(inspection.inputPath);
      if (inspection.resolvedPath !== undefined) pickedPaths.add(inspection.resolvedPath);
      return { canceled: false, inspection };
    },
  );

  // Terminals. Directories from the renderer must have been chosen in the native picker.
  handle(
    IPC_CHANNELS.listTerminals,
    z.union([z.tuple([]), z.tuple([ProjectIdSchema.optional()])]),
    ([projectId]) =>
      engine.call(
        'terminals.list',
        projectId === undefined ? {} : { projectId: projectId as string },
      ),
  );
  handle(IPC_CHANNELS.createTerminal, z.tuple([z.unknown()]), async ([raw]) => {
    const input = parseInput(CreateTerminalInputSchema, raw);
    assertPicked(input.cwd);
    return engine.call('terminals.create', input);
  });
  handle(
    IPC_CHANNELS.renameTerminal,
    z.tuple([TerminalIdSchema, TerminalCustomTitleSchema]),
    ([id, title]) => engine.call('terminals.rename', id as string, title as string | null),
  );
  handle(
    IPC_CHANNELS.associateTerminal,
    z.tuple([TerminalIdSchema, ProjectIdSchema.nullable()]),
    ([id, projectId]) =>
      engine.call('terminals.associate', id as string, projectId as string | null),
  );
  handle(
    IPC_CHANNELS.moveTerminal,
    z.tuple([TerminalIdSchema, TerminalGroupIdSchema.nullable(), PositionSchema]),
    ([id, groupId, position]) =>
      engine.call('terminals.move', id as string, groupId as string | null, position as number),
  );
  handle(IPC_CHANNELS.terminalProjectContext, TerminalArgs, ([id]) =>
    engine.call('terminals.projectContext', id as string),
  );
  handle(IPC_CHANNELS.terminalGit, TerminalArgs, ([id]) =>
    engine.call('terminals.git', id as string),
  );
  handle(IPC_CHANNELS.terminalActivities, NoArgs, () => engine.call('terminals.activities'));
  handle(IPC_CHANNELS.markTerminalReviewed, TerminalArgs, ([id]) =>
    engine.call('terminals.markReviewed', id as string),
  );
  handle(IPC_CHANNELS.terminalLlmUsage, TerminalArgs, ([id]) =>
    engine.call('terminals.llmUsage', id as string),
  );
  handle(
    IPC_CHANNELS.registerTerminalProject,
    z.tuple([TerminalIdSchema, z.unknown()]),
    ([id, input]) => engine.call('terminals.registerProject', id as string, input),
  );
  handle(IPC_CHANNELS.terminateTerminal, TerminalArgs, ([id]) =>
    engine.call('terminals.terminate', id as string),
  );
  handle(IPC_CHANNELS.restartTerminal, TerminalArgs, ([id]) =>
    engine.call('terminals.restart', id as string),
  );
  handle(IPC_CHANNELS.dismissTerminal, TerminalArgs, ([id]) =>
    engine.call('terminals.dismiss', id as string),
  );
  handle(IPC_CHANNELS.terminalCloseInfo, TerminalArgs, ([id]) =>
    engine.call('terminals.closeInfo', id as string),
  );
  handle(IPC_CHANNELS.clearTerminal, TerminalArgs, ([id]) =>
    engine.call('terminals.clear', id as string),
  );
  handle(
    IPC_CHANNELS.attachTerminal,
    z.tuple([
      TerminalIdSchema,
      ViewIdSchema,
      TerminalColumnsSchema.optional(),
      TerminalRowsSchema.optional(),
    ]),
    ([id, viewId, columns, rows]) =>
      // Without a size the view follows the session (SDD-028); undefined is not sent as null.
      columns === undefined || rows === undefined
        ? engine.call('terminals.attach', id as string, viewSubscriber(viewId as string))
        : engine.call(
            'terminals.attach',
            id as string,
            viewSubscriber(viewId as string),
            columns as number,
            rows as number,
          ),
  );
  handle(IPC_CHANNELS.detachTerminal, z.tuple([TerminalIdSchema, ViewIdSchema]), ([id, viewId]) =>
    engine.call('terminals.detach', id as string, viewSubscriber(viewId as string)),
  );
  handle(IPC_CHANNELS.listShells, NoArgs, () => engine.call('terminals.shells'));
  handle(IPC_CHANNELS.getTerminalPreferences, NoArgs, () =>
    engine.call('terminals.getPreferences'),
  );
  handle(IPC_CHANNELS.setTerminalPreferences, z.tuple([z.unknown()]), async ([raw]) => {
    const input = parseInput(UpdateTerminalPreferencesSchema, raw);
    assertPicked(input.defaultWorkingDirectory ?? undefined);
    return engine.call('terminals.setPreferences', input);
  });
  handle(IPC_CHANNELS.getTerminalLayout, z.tuple([TerminalWorkspaceKeySchema]), ([workspace]) =>
    engine.call('terminals.getLayout', workspace as string),
  );
  handle(
    IPC_CHANNELS.setTerminalLayout,
    z.tuple([TerminalWorkspaceKeySchema, z.unknown()]),
    ([workspace, layout]) => engine.call('terminals.setLayout', workspace as string, layout),
  );

  // Terminal groups
  handle(IPC_CHANNELS.listGroups, NoArgs, () => engine.call('groups.list'));
  handle(IPC_CHANNELS.createGroup, z.tuple([TerminalGroupNameSchema]), ([name]) =>
    engine.call('groups.create', name as string),
  );
  handle(
    IPC_CHANNELS.renameGroup,
    z.tuple([TerminalGroupIdSchema, TerminalGroupNameSchema]),
    ([id, name]) => engine.call('groups.rename', id as string, name as string),
  );
  handle(
    IPC_CHANNELS.setGroupCollapsed,
    z.tuple([TerminalGroupIdSchema, z.boolean()]),
    ([id, collapsed]) => engine.call('groups.setCollapsed', id as string, collapsed as boolean),
  );
  handle(
    IPC_CHANNELS.moveGroup,
    z.tuple([TerminalGroupIdSchema, PositionSchema]),
    ([id, position]) => engine.call('groups.move', id as string, position as number),
  );
  handle(
    IPC_CHANNELS.deleteGroup,
    z.tuple([TerminalGroupIdSchema, z.strictObject({ terminateTerminals: z.boolean() })]),
    ([id, options]) =>
      engine.call('groups.delete', id as string, options as { terminateTerminals: boolean }),
  );

  // Git and application information
  handle(IPC_CHANNELS.projectGit, IdArgs, ([projectId]) =>
    engine.call('git.project', projectId as string),
  );
  handle(IPC_CHANNELS.appInfo, NoArgs, () => deps.appInfo());
  // Shared context and AI sessions (SDD-005): IPC arguments are the Engine method's
  // parameters, validated here with the same schemas and again by the Engine.
  const contextChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.contextOverview, 'context.overview'],
    [IPC_CHANNELS.contextList, 'context.list'],
    [IPC_CHANNELS.contextGlobal, 'context.global'],
    [IPC_CHANNELS.contextRecord, 'context.record'],
    [IPC_CHANNELS.contextUpdate, 'context.update'],
    [IPC_CHANNELS.contextRemove, 'context.remove'],
    [IPC_CHANNELS.contextHistory, 'context.history'],
    [IPC_CHANNELS.contextTasks, 'context.tasks'],
    [IPC_CHANNELS.contextCreateTask, 'context.createTask'],
    [IPC_CHANNELS.contextUpdateTask, 'context.updateTask'],
    [IPC_CHANNELS.contextDeleteTask, 'context.deleteTask'],
    [IPC_CHANNELS.contextDecisions, 'context.decisions'],
    [IPC_CHANNELS.contextCreateDecision, 'context.createDecision'],
    [IPC_CHANNELS.contextSetDecisionStatus, 'context.setDecisionStatus'],
    [IPC_CHANNELS.contextBundle, 'context.bundle'],
    [IPC_CHANNELS.contextSnapshot, 'context.snapshot'],
    [IPC_CHANNELS.contextHealth, 'context.health'],
    [IPC_CHANNELS.contextReconcile, 'context.reconcile'],
    [IPC_CHANNELS.contextBudgets, 'context.budgets'],
    [IPC_CHANNELS.contextSetBudgets, 'context.setBudgets'],
    [IPC_CHANNELS.contextPrepareHandoff, 'context.prepareHandoff'],
    [IPC_CHANNELS.contextCreateHandoff, 'context.createHandoff'],
    [IPC_CHANNELS.contextHandoffs, 'context.handoffs'],
    [IPC_CHANNELS.contextHandoff, 'context.handoff'],
    [IPC_CHANNELS.contextSessions, 'context.sessions'],
    [IPC_CHANNELS.contextSessionEvidence, 'context.sessionEvidence'],
    [IPC_CHANNELS.contextEndSession, 'context.endSession'],
    [IPC_CHANNELS.contextSessionForTerminal, 'context.sessionForTerminal'],
    [IPC_CHANNELS.contextProjectConfig, 'context.projectConfig'],
    [IPC_CHANNELS.contextSetProjectConfig, 'context.setProjectConfig'],
    [IPC_CHANNELS.aiStart, 'ai.start'],
    [IPC_CHANNELS.aiTaskExecutionOptions, 'ai.taskExecutionOptions'],
    [IPC_CHANNELS.aiExecuteTask, 'ai.executeTask'],
    [IPC_CHANNELS.aiTaskExecutions, 'ai.taskExecutions'],
    [IPC_CHANNELS.aiCancelTaskExecution, 'ai.cancelTaskExecution'],
    [IPC_CHANNELS.aiReviewTaskExecution, 'ai.reviewTaskExecution'],
    [IPC_CHANNELS.aiTeamProposal, 'ai.teamProposal'],
    [IPC_CHANNELS.aiApproveTeamPlan, 'ai.approveTeamPlan'],
    [IPC_CHANNELS.aiTeamExecutions, 'ai.teamExecutions'],
    [IPC_CHANNELS.aiContinueTeamExecution, 'ai.continueTeamExecution'],
    [IPC_CHANNELS.aiCancelTeamExecution, 'ai.cancelTeamExecution'],
    [IPC_CHANNELS.aiReviewTeamExecution, 'ai.reviewTeamExecution'],
    [IPC_CHANNELS.aiMarkTeamStageSeen, 'ai.markTeamStageSeen'],
    [IPC_CHANNELS.aiActiveTeamExecutions, 'ai.activeTeamExecutions'],
    [IPC_CHANNELS.aiTeamPreferences, 'team.getPreferences'],
    [IPC_CHANNELS.aiSetTeamPreferences, 'team.setPreferences'],
    [IPC_CHANNELS.teamRequestsOptions, 'teamRequests.options'],
    [IPC_CHANNELS.teamRequestsList, 'teamRequests.list'],
    [IPC_CHANNELS.teamRequestsCreate, 'teamRequests.create'],
    [IPC_CHANNELS.teamRequestsUpdate, 'teamRequests.update'],
    [IPC_CHANNELS.teamRequestsRemove, 'teamRequests.remove'],
    [IPC_CHANNELS.teamRequestsAnalyze, 'teamRequests.analyze'],
    [IPC_CHANNELS.teamRequestsCancel, 'teamRequests.cancel'],
    [IPC_CHANNELS.teamRequestsExecute, 'teamRequests.execute'],
    [IPC_CHANNELS.worktreesList, 'worktrees.list'],
    [IPC_CHANNELS.worktreesMerge, 'worktrees.merge'],
    [IPC_CHANNELS.worktreesRemove, 'worktrees.remove'],
    [IPC_CHANNELS.worktreesOpenTerminal, 'worktrees.openTerminal'],
    [IPC_CHANNELS.aiAttach, 'ai.attach'],
    // Quick commands and project actions (PLAN-023).
    [IPC_CHANNELS.quickCommandsList, 'quickCommands.list'],
    [IPC_CHANNELS.quickCommandsCreate, 'quickCommands.create'],
    [IPC_CHANNELS.quickCommandsUpdate, 'quickCommands.update'],
    [IPC_CHANNELS.quickCommandsRemove, 'quickCommands.remove'],
    [IPC_CHANNELS.quickCommandsMove, 'quickCommands.move'],
    [IPC_CHANNELS.quickCommandsSetAssignment, 'quickCommands.setAssignment'],
    [IPC_CHANNELS.quickCommandsRun, 'quickCommands.run'],
    [IPC_CHANNELS.projectsActions, 'projects.actions'],
  ];
  for (const [channel, method] of contextChannels) {
    handle(channel, ENGINE_METHOD_PARAMS[method] as unknown as z.ZodType<unknown[]>, (args) =>
      (engine.call as (name: string, ...params: unknown[]) => Promise<unknown>)(method, ...args),
    );
  }

  // Skills Hub (SDD-006 Milestone B): arguments are the Engine method's parameters.
  const skillChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.skillsList, 'skills.list'],
    [IPC_CHANNELS.skillsDetails, 'skills.details'],
    [IPC_CHANNELS.skillsSuggestions, 'skills.suggestions'],
    [IPC_CHANNELS.skillsSources, 'skills.sources'],
    [IPC_CHANNELS.skillsSetSourceEnabled, 'skills.setSourceEnabled'],
    [IPC_CHANNELS.skillsRemoveSource, 'skills.removeSource'],
    [IPC_CHANNELS.skillsDiscover, 'skills.discover'],
    [IPC_CHANNELS.skillsTemplates, 'skills.templates'],
    [IPC_CHANNELS.skillsCreateFromTemplate, 'skills.createFromTemplate'],
    [IPC_CHANNELS.skillsEdit, 'skills.edit'],
    [IPC_CHANNELS.skillsReadFile, 'skills.readFile'],
    [IPC_CHANNELS.skillsDiff, 'skills.diff'],
    [IPC_CHANNELS.skillsValidate, 'skills.validate'],
    [IPC_CHANNELS.skillsSetEnabled, 'skills.setEnabled'],
    [IPC_CHANNELS.skillsAssign, 'skills.assign'],
    [IPC_CHANNELS.skillsUnassign, 'skills.unassign'],
    [IPC_CHANNELS.skillsRemove, 'skills.remove'],
    [IPC_CHANNELS.skillsResolve, 'skills.resolve'],
    [IPC_CHANNELS.skillsSyncTargets, 'skills.syncTargets'],
    [IPC_CHANNELS.skillsSyncPreview, 'skills.syncPreview'],
    [IPC_CHANNELS.skillsSyncApply, 'skills.syncApply'],
    [IPC_CHANNELS.skillsSyncHistory, 'skills.syncHistory'],
    [IPC_CHANNELS.skillsSyncRollback, 'skills.syncRollback'],
  ];
  for (const [channel, method] of skillChannels) {
    handle(channel, ENGINE_METHOD_PARAMS[method] as unknown as z.ZodType<unknown[]>, (args) =>
      (engine.call as (name: string, ...params: unknown[]) => Promise<unknown>)(method, ...args),
    );
  }
  // Folders are read only when chosen in the native picker (`explicit`) or when they are
  // inside a skill source the user added; the renderer cannot claim either.
  const picked = (folder: string) => pickedPaths.has(folder);
  handle(IPC_CHANNELS.skillsAddSource, z.tuple([AddSkillSourceSchema]), ([input]) => {
    const value = input as AddSkillSourceInput;
    return engine.call('skills.addSource', value, picked(value.path));
  });
  // Usage (SDD-008 Milestone B): a profile folder must come from the native picker.
  handle(IPC_CHANNELS.usageAddProfile, z.tuple([AddUsageProfileSchema]), ([input]) => {
    const value = input as AddUsageProfileInput;
    return engine.call('usage.addProfile', value, picked(value.directory));
  });
  const usageChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.usageOverview, 'usage.overview'],
    [IPC_CHANNELS.usageRefresh, 'usage.refresh'],
    [IPC_CHANNELS.usageUpdateProfile, 'usage.updateProfile'],
    [IPC_CHANNELS.usageRemoveProfile, 'usage.removeProfile'],
    [IPC_CHANNELS.usageSetSettings, 'usage.setSettings'],
  ];
  // Preflight (SDD-007 Milestone A): a folder outside projects must come from the picker.
  handle(IPC_CHANNELS.preflightAddFolder, z.tuple([z.string().min(1).max(4096)]), ([folder]) =>
    engine.call('preflight.addFolder', folder as string, picked(folder as string)),
  );
  const preflightChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.preflightWorkspaces, 'preflight.workspaces'],
    [IPC_CHANNELS.preflightOpenProject, 'preflight.openProject'],
    [IPC_CHANNELS.preflightRemoveWorkspace, 'preflight.removeWorkspace'],
    [IPC_CHANNELS.preflightWorkspace, 'preflight.workspace'],
    [IPC_CHANNELS.preflightSaveConfig, 'preflight.saveConfig'],
    [IPC_CHANNELS.preflightDiscover, 'preflight.discover'],
    [IPC_CHANNELS.preflightEnvironment, 'preflight.environment'],
    [IPC_CHANNELS.preflightPlan, 'preflight.plan'],
    [IPC_CHANNELS.preflightStart, 'preflight.start'],
    [IPC_CHANNELS.preflightCancel, 'preflight.cancel'],
    [IPC_CHANNELS.preflightRuns, 'preflight.runs'],
    [IPC_CHANNELS.preflightRun, 'preflight.run'],
    [IPC_CHANNELS.preflightOutput, 'preflight.output'],
    [IPC_CHANNELS.preflightReport, 'preflight.report'],
  ];
  // Project Hub notes (SDD-010 Milestone A).
  const noteChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.notesList, 'notes.list'],
    [IPC_CHANNELS.notesGet, 'notes.get'],
    [IPC_CHANNELS.notesCreate, 'notes.create'],
    [IPC_CHANNELS.notesUpdate, 'notes.update'],
    [IPC_CHANNELS.notesRemove, 'notes.remove'],
    [IPC_CHANNELS.notesCheckLinks, 'notes.checkLinks'],
  ];
  // The Engine resolves the link inside the project's folder; the renderer never sends a path.
  handle(
    IPC_CHANNELS.notesRevealFile,
    ENGINE_METHOD_PARAMS['notes.filePath'] as unknown as z.ZodType<unknown[]>,
    async ([input]) => {
      deps.revealPath(await engine.call('notes.filePath', input as RevealNoteFileInput));
      return null;
    },
  );
  handle(IPC_CHANNELS.notesOpenExternal, z.tuple([ExternalUrlSchema]), async ([url]) => {
    await deps.openExternal(url as string);
    return null;
  });
  // Project files (SDD-011 Milestone A): the Engine checks every path against the project.
  const fileChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.filesList, 'files.list'],
    [IPC_CHANNELS.filesRead, 'files.read'],
    [IPC_CHANNELS.filesWrite, 'files.write'],
    [IPC_CHANNELS.filesCreate, 'files.create'],
    [IPC_CHANNELS.filesMove, 'files.move'],
    [IPC_CHANNELS.filesVersions, 'files.versions'],
    [IPC_CHANNELS.filesFind, 'files.find'],
    [IPC_CHANNELS.editorGetPreferences, 'editor.getPreferences'],
    [IPC_CHANNELS.editorSetPreferences, 'editor.setPreferences'],
    [IPC_CHANNELS.editorGetLayout, 'editor.getLayout'],
    [IPC_CHANNELS.editorSetLayout, 'editor.setLayout'],
    [IPC_CHANNELS.editorGetLastProject, 'editor.getLastProject'],
    [IPC_CHANNELS.editorSetLastProject, 'editor.setLastProject'],
  ];
  // Docker (SDD-013 Milestone A).
  const dockerChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.dockerStatus, 'docker.status'],
    [IPC_CHANNELS.dockerContexts, 'docker.contexts'],
    [IPC_CHANNELS.dockerSelectContext, 'docker.selectContext'],
    [IPC_CHANNELS.dockerContainers, 'docker.containers'],
    [IPC_CHANNELS.dockerContainer, 'docker.container'],
    [IPC_CHANNELS.dockerLifecycle, 'docker.lifecycle'],
    [IPC_CHANNELS.dockerRename, 'docker.rename'],
    [IPC_CHANNELS.dockerRemove, 'docker.remove'],
    [IPC_CHANNELS.dockerCreate, 'docker.create'],
    [IPC_CHANNELS.dockerStats, 'docker.stats'],
    [IPC_CHANNELS.dockerLogsRead, 'docker.logsRead'],
    [IPC_CHANNELS.dockerLogsClose, 'docker.logsClose'],
    [IPC_CHANNELS.dockerOpenTerminal, 'docker.openTerminal'],
  ];
  // Hosting accounts (SDD-024 Task 04 Milestone A). Tokens arrive only here, are encrypted
  // by the vault and handed to the Engine host; no channel returns them.
  const hostingChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.hostingAccounts, 'hosting.accounts'],
    [IPC_CHANNELS.hostingCreateAccount, 'hosting.createAccount'],
    [IPC_CHANNELS.hostingUpdateAccount, 'hosting.updateAccount'],
    [IPC_CHANNELS.hostingTestAccount, 'hosting.testAccount'],
    [IPC_CHANNELS.hostingRepositories, 'hosting.repositories'],
    [IPC_CHANNELS.hostingSetRemoteAccount, 'hosting.setRemoteAccount'],
    [IPC_CHANNELS.hostingDismissRemote, 'hosting.dismissRemote'],
    [IPC_CHANNELS.hostingCheckAccess, 'hosting.checkAccess'],
    [IPC_CHANNELS.hostingPullRequests, 'hosting.pullRequests'],
    [IPC_CHANNELS.hostingLastPullRequests, 'hosting.lastPullRequests'],
    [IPC_CHANNELS.hostingPullRequestSchedule, 'hosting.pullRequestSchedule'],
    [IPC_CHANNELS.hostingSetPullRequestSettings, 'hosting.setPullRequestSettings'],
  ];
  // Pull request pages (Milestone B): only https pages on github.com or bitbucket.org.
  handle(IPC_CHANNELS.hostingOpenPullRequest, z.tuple([HostingWebUrlSchema]), async ([url]) => {
    await deps.openExternal(url as string);
    return null;
  });
  handle(IPC_CHANNELS.hostingCredentialStatus, NoArgs, async () => deps.hostingVault.status());
  handle(
    IPC_CHANNELS.hostingSaveCredential,
    z.tuple([SaveHostingCredentialSchema]),
    async ([input]) => {
      const { accountId, token } = input as SaveHostingCredentialInput;
      const accounts = await engine.call('hosting.accounts');
      if (!accounts.some((account) => account.id === accountId)) {
        throw new AtlasError('HOSTING_ACCOUNT_NOT_FOUND');
      }
      await deps.hostingVault.save(accountId, token);
      await deps.setHostingCredential(accountId, token);
      return engine.call('hosting.testAccount', accountId);
    },
  );
  handle(
    IPC_CHANNELS.hostingRemoveAccount,
    z.tuple([HostingAccountIdSchema]),
    async ([accountId]) => {
      await engine.call('hosting.removeAccount', accountId as string);
      await deps.hostingVault.remove(accountId as string);
      await deps.setHostingCredential(accountId as string, null);
      return null;
    },
  );
  // Watches and log streams belong to the window; the main process names it.
  handle(IPC_CHANNELS.dockerWatch, z.tuple([z.boolean()]), async ([enabled]) => {
    await engine.call('docker.watch', deps.subscriberId(), enabled as boolean);
    return null;
  });
  handle(IPC_CHANNELS.dockerLogsOpen, z.tuple([OpenContainerLogsSchema]), ([input]) =>
    engine.call('docker.logsOpen', deps.subscriberId(), input as OpenContainerLogsInput),
  );
  // The window's subscriber id comes from the main process, never from the renderer.
  handle(IPC_CHANNELS.filesWatch, z.tuple([WatchFilesSchema]), async ([input]) => {
    await engine.call('files.watch', deps.subscriberId(), input as WatchFilesInput);
    return null;
  });
  // The renderer names a project file; only the Engine turns it into an absolute path.
  handle(IPC_CHANNELS.filesTrash, z.tuple([FileRefSchema]), async ([ref]) => {
    await deps.trashPath(await engine.call('files.absolutePath', ref as FileRef));
    return null;
  });
  handle(IPC_CHANNELS.filesReveal, z.tuple([FileRefSchema]), async ([ref]) => {
    deps.revealPath(await engine.call('files.absolutePath', ref as FileRef));
    return null;
  });
  handle(IPC_CHANNELS.appSetTerminalShortcuts, z.tuple([z.boolean()]), async ([enabled]) => {
    deps.setTerminalShortcuts(enabled as boolean);
    return null;
  });
  handle(
    IPC_CHANNELS.appSetUnsavedFiles,
    z.tuple([z.number().int().min(0).max(10_000)]),
    async ([count]) => {
      deps.setUnsavedFiles(count as number);
      return null;
    },
  );
  const notificationChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.notificationsList, 'notifications.list'],
    [IPC_CHANNELS.notificationsMarkRead, 'notifications.markRead'],
    [IPC_CHANNELS.notificationsMarkAllRead, 'notifications.markAllRead'],
    [IPC_CHANNELS.notificationsRemove, 'notifications.remove'],
    [IPC_CHANNELS.notificationsClear, 'notifications.clear'],
    [IPC_CHANNELS.notificationsPreferences, 'notifications.preferences'],
    [IPC_CHANNELS.notificationsSetPreferences, 'notifications.setPreferences'],
  ];
  // Background jobs (SDD-012 Milestone A).
  const jobChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.jobsCreate, 'jobs.create'],
    [IPC_CHANNELS.jobsList, 'jobs.list'],
    [IPC_CHANNELS.jobsGet, 'jobs.get'],
    [IPC_CHANNELS.jobsCancel, 'jobs.cancel'],
    [IPC_CHANNELS.jobsRetry, 'jobs.retry'],
    [IPC_CHANNELS.jobsOutput, 'jobs.output'],
    [IPC_CHANNELS.jobsSummary, 'jobs.summary'],
    [IPC_CHANNELS.jobsGetSettings, 'jobs.getSettings'],
    [IPC_CHANNELS.jobsSetSettings, 'jobs.setSettings'],
    // AI project audits (SDD-026 Task 01).
    [IPC_CHANNELS.auditOptions, 'audit.options'],
    [IPC_CHANNELS.auditStart, 'audit.start'],
    [IPC_CHANNELS.auditList, 'audit.list'],
    [IPC_CHANNELS.auditGet, 'audit.get'],
    [IPC_CHANNELS.auditCancel, 'audit.cancel'],
    [IPC_CHANNELS.auditDecide, 'audit.decide'],
    [IPC_CHANNELS.auditCreateTasks, 'audit.createTasks'],
    [IPC_CHANNELS.auditWorkflow, 'audit.workflow'],
  ];
  // Extensions Hub (SDD-015 Milestone A): forwarded as they are; the Engine validates.
  const extensionChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.extensionsSearch, 'extensions.search'],
    [IPC_CHANNELS.extensionsDetails, 'extensions.details'],
    [IPC_CHANNELS.extensionsList, 'extensions.list'],
    [IPC_CHANNELS.extensionsInstall, 'extensions.install'],
    [IPC_CHANNELS.extensionsUninstall, 'extensions.uninstall'],
    [IPC_CHANNELS.extensionsSetEnabled, 'extensions.setEnabled'],
    [IPC_CHANNELS.extensionsCheckUpdates, 'extensions.checkUpdates'],
    [IPC_CHANNELS.extensionsContributions, 'extensions.contributions'],
    [IPC_CHANNELS.extensionsGrammar, 'extensions.grammar'],
    [IPC_CHANNELS.extensionsTheme, 'extensions.theme'],
    [IPC_CHANNELS.extensionsSnippets, 'extensions.snippets'],
    [IPC_CHANNELS.extensionsLanguageConfiguration, 'extensions.languageConfiguration'],
    [IPC_CHANNELS.extensionsIconTheme, 'extensions.iconTheme'],
    [IPC_CHANNELS.extensionsIcon, 'extensions.icon'],
    [IPC_CHANNELS.extensionsDiagnostics, 'extensions.diagnostics'],
    [IPC_CHANNELS.extensionsClearDiagnostics, 'extensions.clearDiagnostics'],
    [IPC_CHANNELS.extensionsReportProblem, 'extensions.reportProblem'],
  ];
  // Extension homepages and repositories: https web pages only.
  handle(IPC_CHANNELS.extensionsOpenLink, z.tuple([ExtensionLinkSchema]), async ([url]) => {
    await deps.openExternal(url as string);
    return null;
  });
  // API Workbench (SDD-014 Milestone A). Files to upload are trusted only when picked
  // here; the Engine also accepts files already part of a saved request.
  const pickedUploads = new Set<string>();
  const httpChannels: [string, EngineMethod][] = [
    [IPC_CHANNELS.httpCollections, 'http.collections'],
    [IPC_CHANNELS.httpCreateCollection, 'http.createCollection'],
    [IPC_CHANNELS.httpUpdateCollection, 'http.updateCollection'],
    [IPC_CHANNELS.httpDuplicateCollection, 'http.duplicateCollection'],
    [IPC_CHANNELS.httpDeleteCollection, 'http.deleteCollection'],
    [IPC_CHANNELS.httpCreateFolder, 'http.createFolder'],
    [IPC_CHANNELS.httpRenameFolder, 'http.renameFolder'],
    [IPC_CHANNELS.httpDeleteFolder, 'http.deleteFolder'],
    [IPC_CHANNELS.httpRequest, 'http.request'],
    [IPC_CHANNELS.httpDuplicateRequest, 'http.duplicateRequest'],
    [IPC_CHANNELS.httpDeleteRequest, 'http.deleteRequest'],
    [IPC_CHANNELS.httpMove, 'http.move'],
    [IPC_CHANNELS.httpCancel, 'http.cancel'],
    [IPC_CHANNELS.httpReadBody, 'http.readBody'],
    [IPC_CHANNELS.httpRelease, 'http.release'],
    [IPC_CHANNELS.httpCookies, 'http.cookies'],
    [IPC_CHANNELS.httpClearCookies, 'http.clearCookies'],
    [IPC_CHANNELS.httpHistory, 'http.history'],
    [IPC_CHANNELS.httpClearHistory, 'http.clearHistory'],
    [IPC_CHANNELS.httpRecentUrls, 'http.recentUrls'],
    [IPC_CHANNELS.httpSaveSnapshot, 'http.saveSnapshot'],
    [IPC_CHANNELS.httpSnapshots, 'http.snapshots'],
    [IPC_CHANNELS.httpSnapshot, 'http.snapshot'],
    [IPC_CHANNELS.httpDeleteSnapshot, 'http.deleteSnapshot'],
  ];
  handle(IPC_CHANNELS.httpSend, z.tuple([SendHttpRequestSchema]), ([input]) =>
    engine.call('http.send', deps.subscriberId(), input as SendHttpRequestInput, [
      ...pickedUploads,
    ]),
  );
  handle(IPC_CHANNELS.httpSaveRequest, z.tuple([SaveHttpRequestSchema]), ([input]) =>
    engine.call('http.saveRequest', input as SaveHttpRequestInput, [...pickedUploads]),
  );
  handle(IPC_CHANNELS.httpChooseFile, NoArgs, async () => {
    const result = await deps.showOpenDialog({
      title: 'Choose a file to upload',
      buttonLabel: 'Choose',
      properties: ['openFile'],
    });
    const selected = result.filePaths[0];
    if (result.canceled || selected === undefined) return null;
    pickedUploads.add(selected);
    return { path: selected, name: path.basename(selected).slice(0, 255) || 'file' };
  });
  handle(IPC_CHANNELS.httpSaveResponse, z.tuple([HttpExecutionIdSchema]), async ([id]) => {
    const destination = await deps.chooseSavePath('response');
    if (destination === null) return { saved: false };
    await engine.call('http.saveResponse', id as string, destination);
    return { saved: true };
  });

  for (const [channel, method] of [
    ...extensionChannels,
    ...httpChannels,
    ...usageChannels,
    ...preflightChannels,
    ...notificationChannels,
    ...noteChannels,
    ...jobChannels,
    ...dockerChannels,
    ...hostingChannels,
    ...fileChannels,
  ]) {
    handle(channel, ENGINE_METHOD_PARAMS[method] as unknown as z.ZodType<unknown[]>, (args) =>
      (engine.call as (name: string, ...params: unknown[]) => Promise<unknown>)(method, ...args),
    );
  }
  handle(IPC_CHANNELS.skillsInspect, z.tuple([InspectSkillSchema.shape.path]), ([folder]) =>
    engine.call('skills.inspect', { path: folder as string }, picked(folder as string)),
  );
  // Sync writes into these folders: only picked or Engine-suggested folders are accepted.
  handle(IPC_CHANNELS.skillsSetSyncTargets, z.tuple([SkillSyncTargetsSchema]), async ([input]) => {
    const changes = input as Record<string, string | null | undefined>;
    const suggested = new Set((await engine.call('skills.suggestions')).map((item) => item.path));
    for (const folder of Object.values(changes)) {
      if (typeof folder === 'string' && !picked(folder) && !suggested.has(folder)) {
        throw new AtlasError('SKILL_SOURCE_UNAUTHORIZED');
      }
    }
    return engine.call('skills.setSyncTargets', changes);
  });
  handle(
    IPC_CHANNELS.skillsInspectCollection,
    z.tuple([InspectSkillSchema.shape.path]),
    ([folder]) =>
      engine.call('skills.inspectCollection', { path: folder as string }, picked(folder as string)),
  );
  handle(IPC_CHANNELS.skillsImportCollection, z.tuple([ImportSkillCollectionSchema]), ([input]) => {
    const value = input as ImportSkillCollectionInput;
    return engine.call('skills.importCollection', value, picked(value.path));
  });
  handle(IPC_CHANNELS.skillsImport, z.tuple([ImportSkillSchema]), ([input]) => {
    const value = input as ImportSkillInput;
    return engine.call('skills.import', value, picked(value.path));
  });

  const ClipboardTargetSchema = z.enum(CLIPBOARD_TARGETS).optional();
  // Large enough for "Select all" over the maximum terminal scrollback (50,000 lines).
  const COPY_TEXT_MAX_LENGTH = 16_000_000;
  handle(
    IPC_CHANNELS.copyText,
    z.tuple([z.string().max(COPY_TEXT_MAX_LENGTH), ClipboardTargetSchema]),
    async ([text, target]) => {
      await deps.writeClipboard(
        text as string,
        (target as ClipboardTarget | undefined) ?? 'clipboard',
      );
      return null;
    },
  );
  handle(IPC_CHANNELS.readText, z.tuple([ClipboardTargetSchema]), async ([target]) =>
    deps.readClipboard((target as ClipboardTarget | undefined) ?? 'clipboard'),
  );
  // A plain file name only: the folder always comes from the save dialog.
  const SuggestedNameSchema = z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,119}$/, 'Invalid file name.');
  handle(
    IPC_CHANNELS.saveText,
    z.tuple([SuggestedNameSchema, z.string().max(COPY_TEXT_MAX_LENGTH)]),
    async ([suggestedName, text]) => ({
      saved: await deps.saveTextFile(suggestedName as string, text as string),
    }),
  );

  // Git workflow (SDD-004). The Engine only accepts repository roots it resolved
  // from registered projects or open terminals.
  const RootArgs = z.tuple([GitRepositoryRootSchema]);
  const gitCall = (
    channel: string,
    schema: z.ZodType<unknown[]>,
    method: Parameters<EngineCaller['call']>[0],
  ) =>
    handle(channel, schema, (args) =>
      (engine.call as (method: string, ...params: unknown[]) => Promise<unknown>)(method, ...args),
    );
  gitCall(IPC_CHANNELS.gitRepositories, NoArgs, 'git.repositories');
  gitCall(IPC_CHANNELS.projectGitStates, NoArgs, 'git.projectStates');
  gitCall(IPC_CHANNELS.globalGitIdentity, NoArgs, 'git.globalIdentity');
  gitCall(
    IPC_CHANNELS.setGlobalGitIdentity,
    z.tuple([SetGlobalGitIdentitySchema]),
    'git.setGlobalIdentity',
  );
  gitCall(IPC_CHANNELS.projectGitIdentity, IdArgs, 'git.projectIdentity');
  gitCall(
    IPC_CHANNELS.setProjectGitIdentity,
    z.tuple([ProjectIdSchema, SetProjectGitIdentitySchema]),
    'git.setProjectIdentity',
  );
  gitCall(IPC_CHANNELS.refreshProjectGit, IdArgs, 'git.refreshProject');
  gitCall(
    IPC_CHANNELS.pendingCommits,
    z.tuple([ProjectIdSchema, PendingCommitsSkipSchema]),
    'git.pendingCommits',
  );
  gitCall(
    IPC_CHANNELS.setProjectGitMonitoring,
    z.tuple([ProjectIdSchema, z.boolean()]),
    'git.setProjectMonitoring',
  );
  gitCall(IPC_CHANNELS.gitWorkingTree, RootArgs, 'git.workingTree');
  gitCall(IPC_CHANNELS.gitDiff, z.tuple([GitDiffInputSchema]), 'git.diff');
  gitCall(IPC_CHANNELS.gitStage, z.tuple([GitPathsInputSchema]), 'git.stage');
  gitCall(IPC_CHANNELS.gitUnstage, z.tuple([GitPathsInputSchema]), 'git.unstage');
  gitCall(IPC_CHANNELS.gitCommit, z.tuple([GitCommitInputSchema]), 'git.commit');
  gitCall(IPC_CHANNELS.gitPush, z.tuple([GitPushInputSchema]), 'git.push');
  gitCall(IPC_CHANNELS.gitPull, z.tuple([GitPullInputSchema]), 'git.pull');
  gitCall(IPC_CHANNELS.gitPullInfo, RootArgs, 'git.pullInfo');
  gitCall(IPC_CHANNELS.gitFetch, z.tuple([GitFetchInputSchema]), 'git.fetch');
  gitCall(IPC_CHANNELS.gitBranches, RootArgs, 'git.branches');
  gitCall(IPC_CHANNELS.gitRemotes, RootArgs, 'git.remotes');
  gitCall(IPC_CHANNELS.gitCreateBranch, z.tuple([GitCreateBranchInputSchema]), 'git.createBranch');
  gitCall(IPC_CHANNELS.gitSwitchBranch, z.tuple([GitSwitchBranchInputSchema]), 'git.switchBranch');
  gitCall(IPC_CHANNELS.gitRenameBranch, z.tuple([GitRenameBranchInputSchema]), 'git.renameBranch');
  gitCall(IPC_CHANNELS.gitSuggestMessage, z.tuple([GitPathsInputSchema]), 'git.suggestMessage');
  gitCall(IPC_CHANNELS.gitOperations, NoArgs, 'git.operations');
  gitCall(IPC_CHANNELS.gitCommitContext, RootArgs, 'git.commitContext');
  gitCall(
    IPC_CHANNELS.gitRunPreCommitStep,
    z.tuple([RunPreCommitStepSchema]),
    'git.runPreCommitStep',
  );
  gitCall(IPC_CHANNELS.gitCancelPreCommitStep, z.tuple([z.uuid()]), 'git.cancelPreCommitStep');
  gitCall(IPC_CHANNELS.processesOverview, NoArgs, 'processes.overview');
  // App Builds (PLAN-069). The download path comes from the native save dialog here, never
  // from the window; the EXPO_TOKEN is encrypted by the vault and handed to the Engine.
  // The same schema the Engine parses (PLAN-070): the input is forwarded unchanged.
  gitCall(IPC_CHANNELS.appBuildsOverview, z.tuple([AppBuildsOverviewSchema]), 'appBuilds.overview');
  gitCall(IPC_CHANNELS.appBuildsAccountOverview, NoArgs, 'appBuilds.accountOverview');
  gitCall(IPC_CHANNELS.appBuildsList, z.tuple([ListAppBuildsSchema]), 'appBuilds.list');
  gitCall(IPC_CHANNELS.appBuildsStart, z.tuple([StartAppBuildSchema]), 'appBuilds.start');
  gitCall(IPC_CHANNELS.appBuildsRefresh, z.tuple([AppBuildIdSchema]), 'appBuilds.refresh');
  gitCall(
    IPC_CHANNELS.appBuildsSetValidation,
    z.tuple([SetAppBuildValidationSchema]),
    'appBuilds.setValidation',
  );
  handle(
    IPC_CHANNELS.appBuildsDownload,
    z.tuple([AppBuildIdSchema, AppBuildFileNameSchema]),
    async ([buildId, suggestedName]) => {
      const destination = await deps.chooseSavePath(suggestedName as string);
      if (destination === null) return null;
      return engine.call('appBuilds.download', {
        buildId: buildId as string,
        path: destination,
      });
    },
  );
  handle(IPC_CHANNELS.appBuildsOpenPage, z.tuple([ExpoPageSchema]), async ([url]) => {
    await deps.openExternal(url as string);
    return null;
  });
  handle(IPC_CHANNELS.appBuildsSetToken, z.tuple([ExpoTokenSchema]), async ([token]) => {
    await deps.hostingVault.save(EXPO_TOKEN_CREDENTIAL_ID, token as string);
    await deps.setHostingCredential(EXPO_TOKEN_CREDENTIAL_ID, token as string);
    return null;
  });
  handle(IPC_CHANNELS.appBuildsRemoveToken, NoArgs, async () => {
    await deps.hostingVault.remove(EXPO_TOKEN_CREDENTIAL_ID);
    await deps.setHostingCredential(EXPO_TOKEN_CREDENTIAL_ID, null);
    return null;
  });
  gitCall(IPC_CHANNELS.gitMergePreview, z.tuple([GitMergeInputSchema]), 'git.mergePreview');
  gitCall(IPC_CHANNELS.gitMerge, z.tuple([GitMergeInputSchema]), 'git.merge');
  gitCall(IPC_CHANNELS.gitAbortMerge, RootArgs, 'git.abortMerge');
  gitCall(
    IPC_CHANNELS.gitCherryPickPreview,
    z.tuple([GitMergeInputSchema]),
    'git.cherryPickPreview',
  );
  gitCall(IPC_CHANNELS.gitCherryPick, z.tuple([GitCherryPickInputSchema]), 'git.cherryPick');
  gitCall(IPC_CHANNELS.gitContinueCherryPick, RootArgs, 'git.continueCherryPick');
  gitCall(IPC_CHANNELS.gitSkipCherryPick, RootArgs, 'git.skipCherryPick');
  gitCall(IPC_CHANNELS.gitAbortCherryPick, RootArgs, 'git.abortCherryPick');
  gitCall(IPC_CHANNELS.gitGetProjectSettings, IdArgs, 'git.getProjectSettings');
  gitCall(
    IPC_CHANNELS.gitSetProjectSettings,
    z.tuple([ProjectIdSchema, ProjectGitSettingsSchema]),
    'git.setProjectSettings',
  );
  gitCall(IPC_CHANNELS.gitCancelOperation, z.tuple([GitOperationIdSchema]), 'git.cancelOperation');
  gitCall(IPC_CHANNELS.gitOperationLog, z.tuple([GitOperationLogQuerySchema]), 'git.operationLog');
  gitCall(
    IPC_CHANNELS.gitOperationDetails,
    z.tuple([GitOperationIdSchema]),
    'git.operationDetails',
  );
  gitCall(IPC_CHANNELS.gitReflog, z.tuple([GitReflogInputSchema]), 'git.reflog');
  gitCall(IPC_CHANNELS.gitCommitFiles, z.tuple([GitCommitFilesInputSchema]), 'git.commitFiles');
  gitCall(IPC_CHANNELS.gitLogSettings, NoArgs, 'git.logSettings');
  gitCall(
    IPC_CHANNELS.gitSetLogSettings,
    z.tuple([UpdateGitOperationLogSettingsSchema]),
    'git.setLogSettings',
  );
  gitCall(IPC_CHANNELS.gitGetPreferences, NoArgs, 'git.getPreferences');
  gitCall(
    IPC_CHANNELS.gitSetPreferences,
    z.tuple([UpdateGitPreferencesSchema]),
    'git.setPreferences',
  );

  // ATLAS Sessions (SDD-003 Milestone B). Workspace directories must come from the picker.
  handle(
    IPC_CHANNELS.listSessions,
    z.union([z.tuple([]), z.tuple([ListSessionsInputSchema])]),
    ([filter]) => engine.call('sessions.list', (filter ?? {}) as { includeArchived?: boolean }),
  );
  handle(IPC_CHANNELS.getSession, SessionArgs, ([id]) => engine.call('sessions.get', id as string));
  handle(IPC_CHANNELS.createSession, z.tuple([z.unknown()]), async ([raw]) => {
    const input = parseInput(CreateSessionInputSchema, raw);
    assertPicked(input.workspacePath);
    return engine.call('sessions.create', input);
  });
  handle(
    IPC_CHANNELS.updateSession,
    z.tuple([AtlasSessionIdSchema, z.unknown()]),
    async ([id, raw]) => {
      const input = parseInput(UpdateSessionInputSchema, raw);
      assertPicked(input.workspacePath ?? undefined);
      return engine.call('sessions.update', id as string, input);
    },
  );
  handle(
    IPC_CHANNELS.performSessionAction,
    z.tuple([AtlasSessionIdSchema, SessionActionSchema]),
    ([id, action]) =>
      engine.call('sessions.perform', id as string, action as z.infer<typeof SessionActionSchema>),
  );
  handle(IPC_CHANNELS.sessionEvents, SessionArgs, ([id]) =>
    engine.call('sessions.events', id as string),
  );
  handle(IPC_CHANNELS.addSessionTask, z.tuple([AtlasSessionIdSchema, z.unknown()]), ([id, input]) =>
    engine.call('sessions.addTask', id as string, input),
  );
  handle(
    IPC_CHANNELS.updateSessionTask,
    z.tuple([AtlasSessionIdSchema, SessionTaskIdSchema, z.unknown()]),
    ([id, taskId, input]) =>
      engine.call('sessions.updateTask', id as string, taskId as string, input),
  );
  handle(IPC_CHANNELS.removeSessionTask, SessionTaskArgs, ([id, taskId]) =>
    engine.call('sessions.removeTask', id as string, taskId as string),
  );
  handle(IPC_CHANNELS.cancelSessionTask, SessionTaskArgs, ([id, taskId]) =>
    engine.call('sessions.cancelTask', id as string, taskId as string),
  );
  handle(IPC_CHANNELS.getSessionSettings, NoArgs, () => engine.call('sessions.getSettings'));
  handle(IPC_CHANNELS.setSessionSettings, z.tuple([z.unknown()]), ([input]) =>
    engine.call('sessions.setSettings', input),
  );

  on(
    IPC_SEND_CHANNELS.writeTerminal,
    z.tuple([TerminalIdSchema, TerminalInputDataSchema]),
    ([id, data]) => engine.call('terminals.write', id as string, data as string),
  );
  on(
    IPC_SEND_CHANNELS.resizeTerminal,
    z.tuple([TerminalIdSchema, TerminalColumnsSchema, TerminalRowsSchema]),
    ([id, columns, rows]) =>
      engine.call('terminals.resize', id as string, columns as number, rows as number),
  );
  on(
    IPC_SEND_CHANNELS.acknowledgeTerminal,
    z.tuple([TerminalIdSchema, ViewIdSchema, z.number().int().min(0).max(1e9)]),
    ([id, viewId, characters]) =>
      engine.call(
        'terminals.ack',
        id as string,
        viewSubscriber(viewId as string),
        characters as number,
      ),
  );

  return () => {
    for (const channel of Object.values(IPC_CHANNELS)) deps.ipcMain.removeHandler(channel);
    for (const channel of Object.values(IPC_SEND_CHANNELS))
      deps.ipcMain.removeAllListeners(channel);
  };
}
