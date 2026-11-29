import {
  IPC_CHANNELS,
  IPC_EVENT_CHANNELS,
  IPC_SEND_CHANNELS,
  type AppCommand,
  type AtlasApi,
  type SessionChangedEvent,
  type TerminalEventMessage,
} from '@atlas/contracts/ipc';
import type { AtlasNotification } from '@atlas/contracts';
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';

/** Subscribes to a main-process event without exposing the IpcRendererEvent. */
function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

// Only typed, purpose-specific calls are exposed. The renderer never receives
// ipcRenderer, Node.js APIs, filesystem or database handles.
const api: AtlasApi = {
  files: {
    // Sandboxed renderers cannot see paths of dropped files; Electron exposes them here only.
    pathFor: (file) => webUtils.getPathForFile(file),
  },
  projects: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.listProjects),
    get: (id) => ipcRenderer.invoke(IPC_CHANNELS.getProject, id),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.createProject, input),
    update: (id, input) => ipcRenderer.invoke(IPC_CHANNELS.updateProject, id, input),
    remove: (id) => ipcRenderer.invoke(IPC_CHANNELS.removeProject, id),
    select: (id) => ipcRenderer.invoke(IPC_CHANNELS.selectProject, id),
    getSelected: () => ipcRenderer.invoke(IPC_CHANNELS.getSelectedProject),
  },
  dialog: {
    chooseDirectory: (purpose) =>
      purpose === undefined
        ? ipcRenderer.invoke(IPC_CHANNELS.chooseDirectory)
        : ipcRenderer.invoke(IPC_CHANNELS.chooseDirectory, purpose),
  },
  terminals: {
    list: (projectId) =>
      projectId === undefined
        ? ipcRenderer.invoke(IPC_CHANNELS.listTerminals)
        : ipcRenderer.invoke(IPC_CHANNELS.listTerminals, projectId),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.createTerminal, input),
    rename: (id, title) => ipcRenderer.invoke(IPC_CHANNELS.renameTerminal, id, title),
    associate: (id, projectId) => ipcRenderer.invoke(IPC_CHANNELS.associateTerminal, id, projectId),
    move: (id, groupId, position) =>
      ipcRenderer.invoke(IPC_CHANNELS.moveTerminal, id, groupId, position),
    projectContext: (id) => ipcRenderer.invoke(IPC_CHANNELS.terminalProjectContext, id),
    git: (id) => ipcRenderer.invoke(IPC_CHANNELS.terminalGit, id),
    llmUsage: (id) => ipcRenderer.invoke(IPC_CHANNELS.terminalLlmUsage, id),
    activities: () => ipcRenderer.invoke(IPC_CHANNELS.terminalActivities),
    markReviewed: (id) => ipcRenderer.invoke(IPC_CHANNELS.markTerminalReviewed, id),
    registerProject: (id, input) =>
      ipcRenderer.invoke(IPC_CHANNELS.registerTerminalProject, id, input),
    terminate: (id) => ipcRenderer.invoke(IPC_CHANNELS.terminateTerminal, id),
    restart: (id) => ipcRenderer.invoke(IPC_CHANNELS.restartTerminal, id),
    dismiss: (id) => ipcRenderer.invoke(IPC_CHANNELS.dismissTerminal, id),
    closeInfo: (id) => ipcRenderer.invoke(IPC_CHANNELS.terminalCloseInfo, id),
    clear: (id) => ipcRenderer.invoke(IPC_CHANNELS.clearTerminal, id),
    attach: (id, viewId, columns, rows) =>
      columns === undefined || rows === undefined
        ? ipcRenderer.invoke(IPC_CHANNELS.attachTerminal, id, viewId)
        : ipcRenderer.invoke(IPC_CHANNELS.attachTerminal, id, viewId, columns, rows),
    detach: (id, viewId) => ipcRenderer.invoke(IPC_CHANNELS.detachTerminal, id, viewId),
    shells: () => ipcRenderer.invoke(IPC_CHANNELS.listShells),
    getPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.getTerminalPreferences),
    setPreferences: (input) => ipcRenderer.invoke(IPC_CHANNELS.setTerminalPreferences, input),
    getLayout: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.getTerminalLayout, projectId),
    setLayout: (projectId, layout) =>
      ipcRenderer.invoke(IPC_CHANNELS.setTerminalLayout, projectId, layout),
    write: (id, data) => ipcRenderer.send(IPC_SEND_CHANNELS.writeTerminal, id, data),
    resize: (id, columns, rows) =>
      ipcRenderer.send(IPC_SEND_CHANNELS.resizeTerminal, id, columns, rows),
    acknowledge: (id, viewId, characters) =>
      ipcRenderer.send(IPC_SEND_CHANNELS.acknowledgeTerminal, id, viewId, characters),
    onEvent: (listener) =>
      subscribe<TerminalEventMessage>(IPC_EVENT_CHANNELS.terminalEvent, listener),
  },
  groups: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.listGroups),
    create: (name) => ipcRenderer.invoke(IPC_CHANNELS.createGroup, name),
    rename: (id, name) => ipcRenderer.invoke(IPC_CHANNELS.renameGroup, id, name),
    setCollapsed: (id, collapsed) =>
      ipcRenderer.invoke(IPC_CHANNELS.setGroupCollapsed, id, collapsed),
    move: (id, position) => ipcRenderer.invoke(IPC_CHANNELS.moveGroup, id, position),
    delete: (id, options) => ipcRenderer.invoke(IPC_CHANNELS.deleteGroup, id, options),
  },
  git: {
    project: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.projectGit, projectId),
    projectStates: () => ipcRenderer.invoke(IPC_CHANNELS.projectGitStates),
    globalIdentity: () => ipcRenderer.invoke(IPC_CHANNELS.globalGitIdentity),
    setGlobalIdentity: (input) => ipcRenderer.invoke(IPC_CHANNELS.setGlobalGitIdentity, input),
    projectIdentity: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.projectGitIdentity, projectId),
    setProjectIdentity: (projectId, input) =>
      ipcRenderer.invoke(IPC_CHANNELS.setProjectGitIdentity, projectId, input),
    refreshProject: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.refreshProjectGit, projectId),
    pendingCommits: (projectId, skip) =>
      ipcRenderer.invoke(IPC_CHANNELS.pendingCommits, projectId, skip),
    setProjectMonitoring: (projectId, enabled) =>
      ipcRenderer.invoke(IPC_CHANNELS.setProjectGitMonitoring, projectId, enabled),
    repositories: () => ipcRenderer.invoke(IPC_CHANNELS.gitRepositories),
    workingTree: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitWorkingTree, root),
    diff: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitDiff, input),
    stage: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitStage, input),
    unstage: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitUnstage, input),
    commit: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitCommit, input),
    push: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitPush, input),
    pull: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitPull, input),
    pullInfo: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitPullInfo, root),
    fetch: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitFetch, input),
    branches: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitBranches, root),
    remotes: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitRemotes, root),
    createBranch: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitCreateBranch, input),
    switchBranch: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitSwitchBranch, input),
    renameBranch: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitRenameBranch, input),
    suggestMessage: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitSuggestMessage, input),
    operations: () => ipcRenderer.invoke(IPC_CHANNELS.gitOperations),
    cancelOperation: (id) => ipcRenderer.invoke(IPC_CHANNELS.gitCancelOperation, id),
    operationLog: (query) => ipcRenderer.invoke(IPC_CHANNELS.gitOperationLog, query),
    operationDetails: (id) => ipcRenderer.invoke(IPC_CHANNELS.gitOperationDetails, id),
    reflog: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitReflog, input),
    commitFiles: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitCommitFiles, input),
    logSettings: () => ipcRenderer.invoke(IPC_CHANNELS.gitLogSettings),
    setLogSettings: (changes) => ipcRenderer.invoke(IPC_CHANNELS.gitSetLogSettings, changes),
    getPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.gitGetPreferences),
    setPreferences: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitSetPreferences, input),
    commitContext: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitCommitContext, root),
    runPreCommitStep: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitRunPreCommitStep, input),
    cancelPreCommitStep: (runId) => ipcRenderer.invoke(IPC_CHANNELS.gitCancelPreCommitStep, runId),
    mergePreview: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitMergePreview, input),
    merge: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitMerge, input),
    abortMerge: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitAbortMerge, root),
    cherryPickPreview: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitCherryPickPreview, input),
    cherryPick: (input) => ipcRenderer.invoke(IPC_CHANNELS.gitCherryPick, input),
    continueCherryPick: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitContinueCherryPick, root),
    skipCherryPick: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitSkipCherryPick, root),
    abortCherryPick: (root) => ipcRenderer.invoke(IPC_CHANNELS.gitAbortCherryPick, root),
    getProjectSettings: (projectId) =>
      ipcRenderer.invoke(IPC_CHANNELS.gitGetProjectSettings, projectId),
    setProjectSettings: (projectId, settings) =>
      ipcRenderer.invoke(IPC_CHANNELS.gitSetProjectSettings, projectId, settings),
  },
  sessions: {
    list: (filter) =>
      filter === undefined
        ? ipcRenderer.invoke(IPC_CHANNELS.listSessions)
        : ipcRenderer.invoke(IPC_CHANNELS.listSessions, filter),
    get: (id) => ipcRenderer.invoke(IPC_CHANNELS.getSession, id),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.createSession, input),
    update: (id, input) => ipcRenderer.invoke(IPC_CHANNELS.updateSession, id, input),
    perform: (id, action) => ipcRenderer.invoke(IPC_CHANNELS.performSessionAction, id, action),
    events: (id) => ipcRenderer.invoke(IPC_CHANNELS.sessionEvents, id),
    addTask: (id, input) => ipcRenderer.invoke(IPC_CHANNELS.addSessionTask, id, input),
    updateTask: (id, taskId, input) =>
      ipcRenderer.invoke(IPC_CHANNELS.updateSessionTask, id, taskId, input),
    removeTask: (id, taskId) => ipcRenderer.invoke(IPC_CHANNELS.removeSessionTask, id, taskId),
    cancelTask: (id, taskId) => ipcRenderer.invoke(IPC_CHANNELS.cancelSessionTask, id, taskId),
    getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.getSessionSettings),
    setSettings: (input) => ipcRenderer.invoke(IPC_CHANNELS.setSessionSettings, input),
    onChanged: (listener) =>
      subscribe<SessionChangedEvent>(IPC_EVENT_CHANNELS.sessionChanged, listener),
  },
  context: {
    overview: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextOverview, ...args),
    list: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextList, ...args),
    global: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextGlobal, ...args),
    record: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextRecord, ...args),
    update: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextUpdate, ...args),
    remove: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextRemove, ...args),
    history: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextHistory, ...args),
    tasks: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextTasks, ...args),
    createTask: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextCreateTask, ...args),
    updateTask: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextUpdateTask, ...args),
    deleteTask: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextDeleteTask, ...args),
    decisions: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextDecisions, ...args),
    createDecision: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextCreateDecision, ...args),
    setDecisionStatus: (...args) =>
      ipcRenderer.invoke(IPC_CHANNELS.contextSetDecisionStatus, ...args),
    bundle: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextBundle, ...args),
    snapshot: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextSnapshot, ...args),
    health: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextHealth, ...args),
    reconcile: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextReconcile, ...args),
    budgets: () => ipcRenderer.invoke(IPC_CHANNELS.contextBudgets),
    setBudgets: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextSetBudgets, ...args),
    prepareHandoff: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextPrepareHandoff, ...args),
    createHandoff: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextCreateHandoff, ...args),
    handoffs: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextHandoffs, ...args),
    handoff: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextHandoff, ...args),
    sessions: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextSessions, ...args),
    sessionEvidence: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextSessionEvidence, ...args),
    endSession: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextEndSession, ...args),
    sessionForTerminal: (...args) =>
      ipcRenderer.invoke(IPC_CHANNELS.contextSessionForTerminal, ...args),
    projectConfig: (...args) => ipcRenderer.invoke(IPC_CHANNELS.contextProjectConfig, ...args),
    setProjectConfig: (...args) =>
      ipcRenderer.invoke(IPC_CHANNELS.contextSetProjectConfig, ...args),
  },
  skills: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.skillsList),
    details: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsDetails, ...args),
    suggestions: () => ipcRenderer.invoke(IPC_CHANNELS.skillsSuggestions),
    sources: () => ipcRenderer.invoke(IPC_CHANNELS.skillsSources),
    addSource: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsAddSource, ...args),
    setSourceEnabled: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsSetSourceEnabled, ...args),
    removeSource: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsRemoveSource, ...args),
    discover: () => ipcRenderer.invoke(IPC_CHANNELS.skillsDiscover),
    inspect: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsInspect, ...args),
    import: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsImport, ...args),
    inspectCollection: (path) => ipcRenderer.invoke(IPC_CHANNELS.skillsInspectCollection, path),
    importCollection: (input) => ipcRenderer.invoke(IPC_CHANNELS.skillsImportCollection, input),
    templates: () => ipcRenderer.invoke(IPC_CHANNELS.skillsTemplates),
    createFromTemplate: (...args) =>
      ipcRenderer.invoke(IPC_CHANNELS.skillsCreateFromTemplate, ...args),
    edit: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsEdit, ...args),
    readFile: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsReadFile, ...args),
    diff: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsDiff, ...args),
    validate: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsValidate, ...args),
    setEnabled: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsSetEnabled, ...args),
    assign: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsAssign, ...args),
    unassign: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsUnassign, ...args),
    remove: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsRemove, ...args),
    resolve: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsResolve, ...args),
    syncTargets: () => ipcRenderer.invoke(IPC_CHANNELS.skillsSyncTargets),
    setSyncTargets: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsSetSyncTargets, ...args),
    syncPreview: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsSyncPreview, ...args),
    syncApply: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsSyncApply, ...args),
    syncHistory: () => ipcRenderer.invoke(IPC_CHANNELS.skillsSyncHistory),
    syncRollback: (...args) => ipcRenderer.invoke(IPC_CHANNELS.skillsSyncRollback, ...args),
  },
  quickCommands: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.quickCommandsList),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.quickCommandsCreate, input),
    update: (id, input) => ipcRenderer.invoke(IPC_CHANNELS.quickCommandsUpdate, id, input),
    remove: (id) => ipcRenderer.invoke(IPC_CHANNELS.quickCommandsRemove, id),
    move: (id, direction) => ipcRenderer.invoke(IPC_CHANNELS.quickCommandsMove, id, direction),
    setAssignment: (input) => ipcRenderer.invoke(IPC_CHANNELS.quickCommandsSetAssignment, input),
    run: (input) => ipcRenderer.invoke(IPC_CHANNELS.quickCommandsRun, input),
    projectActions: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.projectsActions, projectId),
  },
  usage: {
    overview: (query) => ipcRenderer.invoke(IPC_CHANNELS.usageOverview, query ?? {}),
    refresh: (profileId) => ipcRenderer.invoke(IPC_CHANNELS.usageRefresh, profileId),
    addProfile: (input) => ipcRenderer.invoke(IPC_CHANNELS.usageAddProfile, input),
    updateProfile: (id, changes) =>
      ipcRenderer.invoke(IPC_CHANNELS.usageUpdateProfile, id, changes),
    removeProfile: (id) => ipcRenderer.invoke(IPC_CHANNELS.usageRemoveProfile, id),
    setSettings: (changes) => ipcRenderer.invoke(IPC_CHANNELS.usageSetSettings, changes),
  },
  preflight: {
    workspaces: () => ipcRenderer.invoke(IPC_CHANNELS.preflightWorkspaces),
    openProject: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.preflightOpenProject, projectId),
    addFolder: (folder) => ipcRenderer.invoke(IPC_CHANNELS.preflightAddFolder, folder),
    removeWorkspace: (id) => ipcRenderer.invoke(IPC_CHANNELS.preflightRemoveWorkspace, id),
    workspace: (id) => ipcRenderer.invoke(IPC_CHANNELS.preflightWorkspace, id),
    saveConfig: (id, config) => ipcRenderer.invoke(IPC_CHANNELS.preflightSaveConfig, id, config),
    discover: (id) => ipcRenderer.invoke(IPC_CHANNELS.preflightDiscover, id),
    environment: (refresh) => ipcRenderer.invoke(IPC_CHANNELS.preflightEnvironment, refresh),
    plan: (selection) => ipcRenderer.invoke(IPC_CHANNELS.preflightPlan, selection),
    start: (input) => ipcRenderer.invoke(IPC_CHANNELS.preflightStart, input),
    cancel: (runId) => ipcRenderer.invoke(IPC_CHANNELS.preflightCancel, runId),
    runs: (query) => ipcRenderer.invoke(IPC_CHANNELS.preflightRuns, query),
    run: (runId) => ipcRenderer.invoke(IPC_CHANNELS.preflightRun, runId),
    output: (query) => ipcRenderer.invoke(IPC_CHANNELS.preflightOutput, query),
    report: (runId) => ipcRenderer.invoke(IPC_CHANNELS.preflightReport, runId),
  },
  notifications: {
    list: (query) => ipcRenderer.invoke(IPC_CHANNELS.notificationsList, query),
    markRead: (id) => ipcRenderer.invoke(IPC_CHANNELS.notificationsMarkRead, id),
    markAllRead: () => ipcRenderer.invoke(IPC_CHANNELS.notificationsMarkAllRead),
    remove: (id) => ipcRenderer.invoke(IPC_CHANNELS.notificationsRemove, id),
    clear: () => ipcRenderer.invoke(IPC_CHANNELS.notificationsClear),
    preferences: () => ipcRenderer.invoke(IPC_CHANNELS.notificationsPreferences),
    setPreferences: (preferences) =>
      ipcRenderer.invoke(IPC_CHANNELS.notificationsSetPreferences, preferences),
    onActivated: (listener) =>
      subscribe<AtlasNotification>(IPC_EVENT_CHANNELS.notificationActivated, listener),
  },
  projectFiles: {
    list: (input) => ipcRenderer.invoke(IPC_CHANNELS.filesList, input),
    read: (ref) => ipcRenderer.invoke(IPC_CHANNELS.filesRead, ref),
    write: (input) => ipcRenderer.invoke(IPC_CHANNELS.filesWrite, input),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.filesCreate, input),
    move: (input) => ipcRenderer.invoke(IPC_CHANNELS.filesMove, input),
    trash: (ref) => ipcRenderer.invoke(IPC_CHANNELS.filesTrash, ref),
    reveal: (ref) => ipcRenderer.invoke(IPC_CHANNELS.filesReveal, ref),
    versions: (input) => ipcRenderer.invoke(IPC_CHANNELS.filesVersions, input),
    find: (input) => ipcRenderer.invoke(IPC_CHANNELS.filesFind, input),
    watch: (input) => ipcRenderer.invoke(IPC_CHANNELS.filesWatch, input),
  },
  editor: {
    getPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.editorGetPreferences),
    setPreferences: (changes) => ipcRenderer.invoke(IPC_CHANNELS.editorSetPreferences, changes),
    getLayout: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.editorGetLayout, projectId),
    setLayout: (projectId, layout) =>
      ipcRenderer.invoke(IPC_CHANNELS.editorSetLayout, projectId, layout),
    getLastProject: () => ipcRenderer.invoke(IPC_CHANNELS.editorGetLastProject),
    setLastProject: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.editorSetLastProject, projectId),
  },
  extensions: {
    search: (input) => ipcRenderer.invoke(IPC_CHANNELS.extensionsSearch, input),
    details: (input) => ipcRenderer.invoke(IPC_CHANNELS.extensionsDetails, input),
    list: (input) => ipcRenderer.invoke(IPC_CHANNELS.extensionsList, input),
    install: (input) => ipcRenderer.invoke(IPC_CHANNELS.extensionsInstall, input),
    uninstall: (id) => ipcRenderer.invoke(IPC_CHANNELS.extensionsUninstall, id),
    setEnabled: (input) => ipcRenderer.invoke(IPC_CHANNELS.extensionsSetEnabled, input),
    checkUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.extensionsCheckUpdates),
    contributions: (query) => ipcRenderer.invoke(IPC_CHANNELS.extensionsContributions, query),
    grammar: (ref) => ipcRenderer.invoke(IPC_CHANNELS.extensionsGrammar, ref),
    theme: (key) => ipcRenderer.invoke(IPC_CHANNELS.extensionsTheme, key),
    snippets: (ref) => ipcRenderer.invoke(IPC_CHANNELS.extensionsSnippets, ref),
    languageConfiguration: (ref) =>
      ipcRenderer.invoke(IPC_CHANNELS.extensionsLanguageConfiguration, ref),
    iconTheme: (key) => ipcRenderer.invoke(IPC_CHANNELS.extensionsIconTheme, key),
    icon: (ref) => ipcRenderer.invoke(IPC_CHANNELS.extensionsIcon, ref),
    diagnostics: (id) => ipcRenderer.invoke(IPC_CHANNELS.extensionsDiagnostics, id),
    clearDiagnostics: (id) => ipcRenderer.invoke(IPC_CHANNELS.extensionsClearDiagnostics, id),
    reportProblem: (input) => ipcRenderer.invoke(IPC_CHANNELS.extensionsReportProblem, input),
    openLink: (url) => ipcRenderer.invoke(IPC_CHANNELS.extensionsOpenLink, url),
  },
  jobs: {
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.jobsCreate, input),
    list: (query) => ipcRenderer.invoke(IPC_CHANNELS.jobsList, query),
    get: (id) => ipcRenderer.invoke(IPC_CHANNELS.jobsGet, id),
    cancel: (id) => ipcRenderer.invoke(IPC_CHANNELS.jobsCancel, id),
    retry: (id) => ipcRenderer.invoke(IPC_CHANNELS.jobsRetry, id),
    output: (query) => ipcRenderer.invoke(IPC_CHANNELS.jobsOutput, query),
    summary: () => ipcRenderer.invoke(IPC_CHANNELS.jobsSummary),
    getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.jobsGetSettings),
    setSettings: (input) => ipcRenderer.invoke(IPC_CHANNELS.jobsSetSettings, input),
  },
  audit: {
    options: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.auditOptions, projectId),
    start: (input) => ipcRenderer.invoke(IPC_CHANNELS.auditStart, input),
    list: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.auditList, projectId),
    get: (id) => ipcRenderer.invoke(IPC_CHANNELS.auditGet, id),
    cancel: (id) => ipcRenderer.invoke(IPC_CHANNELS.auditCancel, id),
    decide: (input) => ipcRenderer.invoke(IPC_CHANNELS.auditDecide, input),
    createTasks: (input) => ipcRenderer.invoke(IPC_CHANNELS.auditCreateTasks, input),
    workflow: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.auditWorkflow, projectId),
  },
  docker: {
    status: () => ipcRenderer.invoke(IPC_CHANNELS.dockerStatus),
    contexts: () => ipcRenderer.invoke(IPC_CHANNELS.dockerContexts),
    selectContext: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerSelectContext, input),
    containers: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerContainers, input),
    container: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerContainer, input),
    lifecycle: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerLifecycle, input),
    rename: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerRename, input),
    remove: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerRemove, input),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerCreate, input),
    stats: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerStats, input),
    watch: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.dockerWatch, enabled),
    logsOpen: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerLogsOpen, input),
    logsRead: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerLogsRead, input),
    logsClose: (sessionId) => ipcRenderer.invoke(IPC_CHANNELS.dockerLogsClose, sessionId),
    openTerminal: (input) => ipcRenderer.invoke(IPC_CHANNELS.dockerOpenTerminal, input),
  },
  http: {
    collections: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpCollections, input),
    createCollection: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpCreateCollection, input),
    updateCollection: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpUpdateCollection, input),
    duplicateCollection: (id) => ipcRenderer.invoke(IPC_CHANNELS.httpDuplicateCollection, id),
    deleteCollection: (id) => ipcRenderer.invoke(IPC_CHANNELS.httpDeleteCollection, id),
    createFolder: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpCreateFolder, input),
    renameFolder: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpRenameFolder, input),
    deleteFolder: (id) => ipcRenderer.invoke(IPC_CHANNELS.httpDeleteFolder, id),
    request: (id) => ipcRenderer.invoke(IPC_CHANNELS.httpRequest, id),
    saveRequest: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpSaveRequest, input),
    duplicateRequest: (id) => ipcRenderer.invoke(IPC_CHANNELS.httpDuplicateRequest, id),
    deleteRequest: (id) => ipcRenderer.invoke(IPC_CHANNELS.httpDeleteRequest, id),
    move: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpMove, input),
    send: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpSend, input),
    cancel: (executionId) => ipcRenderer.invoke(IPC_CHANNELS.httpCancel, executionId),
    readBody: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpReadBody, input),
    saveResponse: (executionId) => ipcRenderer.invoke(IPC_CHANNELS.httpSaveResponse, executionId),
    release: (executionId) => ipcRenderer.invoke(IPC_CHANNELS.httpRelease, executionId),
    chooseFile: () => ipcRenderer.invoke(IPC_CHANNELS.httpChooseFile),
    cookies: (collectionId) => ipcRenderer.invoke(IPC_CHANNELS.httpCookies, collectionId),
    clearCookies: (collectionId) => ipcRenderer.invoke(IPC_CHANNELS.httpClearCookies, collectionId),
    history: (query) => ipcRenderer.invoke(IPC_CHANNELS.httpHistory, query),
    clearHistory: () => ipcRenderer.invoke(IPC_CHANNELS.httpClearHistory),
    recentUrls: () => ipcRenderer.invoke(IPC_CHANNELS.httpRecentUrls),
    saveSnapshot: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpSaveSnapshot, input),
    snapshots: (input) => ipcRenderer.invoke(IPC_CHANNELS.httpSnapshots, input),
    snapshot: (id) => ipcRenderer.invoke(IPC_CHANNELS.httpSnapshot, id),
    deleteSnapshot: (id) => ipcRenderer.invoke(IPC_CHANNELS.httpDeleteSnapshot, id),
  },
  hosting: {
    credentialStatus: () => ipcRenderer.invoke(IPC_CHANNELS.hostingCredentialStatus),
    accounts: () => ipcRenderer.invoke(IPC_CHANNELS.hostingAccounts),
    createAccount: (input) => ipcRenderer.invoke(IPC_CHANNELS.hostingCreateAccount, input),
    updateAccount: (input) => ipcRenderer.invoke(IPC_CHANNELS.hostingUpdateAccount, input),
    removeAccount: (accountId) => ipcRenderer.invoke(IPC_CHANNELS.hostingRemoveAccount, accountId),
    saveCredential: (input) => ipcRenderer.invoke(IPC_CHANNELS.hostingSaveCredential, input),
    testAccount: (accountId) => ipcRenderer.invoke(IPC_CHANNELS.hostingTestAccount, accountId),
    repositories: () => ipcRenderer.invoke(IPC_CHANNELS.hostingRepositories),
    setRemoteAccount: (input) => ipcRenderer.invoke(IPC_CHANNELS.hostingSetRemoteAccount, input),
    dismissRemote: (input) => ipcRenderer.invoke(IPC_CHANNELS.hostingDismissRemote, input),
    checkAccess: (input) => ipcRenderer.invoke(IPC_CHANNELS.hostingCheckAccess, input),
    pullRequests: (input) => ipcRenderer.invoke(IPC_CHANNELS.hostingPullRequests, input),
    lastPullRequests: () => ipcRenderer.invoke(IPC_CHANNELS.hostingLastPullRequests),
    openPullRequest: (url) => ipcRenderer.invoke(IPC_CHANNELS.hostingOpenPullRequest, url),
    pullRequestSchedule: () => ipcRenderer.invoke(IPC_CHANNELS.hostingPullRequestSchedule),
    setPullRequestSettings: (settings) =>
      ipcRenderer.invoke(IPC_CHANNELS.hostingSetPullRequestSettings, settings),
  },
  notes: {
    list: (query) => ipcRenderer.invoke(IPC_CHANNELS.notesList, query),
    get: (id) => ipcRenderer.invoke(IPC_CHANNELS.notesGet, id),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.notesCreate, input),
    update: (id, input) => ipcRenderer.invoke(IPC_CHANNELS.notesUpdate, id, input),
    remove: (id) => ipcRenderer.invoke(IPC_CHANNELS.notesRemove, id),
    checkLinks: (input) => ipcRenderer.invoke(IPC_CHANNELS.notesCheckLinks, input),
    revealFile: (input) => ipcRenderer.invoke(IPC_CHANNELS.notesRevealFile, input),
    openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.notesOpenExternal, url),
  },
  ai: {
    start: (input) => ipcRenderer.invoke(IPC_CHANNELS.aiStart, input),
    attach: (input) => ipcRenderer.invoke(IPC_CHANNELS.aiAttach, input),
    taskExecutionOptions: (target, taskId) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiTaskExecutionOptions, target, taskId),
    executeTask: (input) => ipcRenderer.invoke(IPC_CHANNELS.aiExecuteTask, input),
    taskExecutions: (target, taskId) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiTaskExecutions, target, taskId),
    cancelTaskExecution: (target, id) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiCancelTaskExecution, target, id),
    reviewTaskExecution: (target, id) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiReviewTaskExecution, target, id),
    teamProposal: (target, taskId) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiTeamProposal, target, taskId),
    approveTeamPlan: (input) => ipcRenderer.invoke(IPC_CHANNELS.aiApproveTeamPlan, input),
    teamExecutions: (target, taskId) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiTeamExecutions, target, taskId),
    continueTeamExecution: (target, id, action, stageIndex) =>
      stageIndex === undefined
        ? ipcRenderer.invoke(IPC_CHANNELS.aiContinueTeamExecution, target, id, action)
        : ipcRenderer.invoke(IPC_CHANNELS.aiContinueTeamExecution, target, id, action, stageIndex),
    cancelTeamExecution: (target, id) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiCancelTeamExecution, target, id),
    reviewTeamExecution: (target, id) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiReviewTeamExecution, target, id),
    markTeamStageSeen: (target, id, stageIndex) =>
      ipcRenderer.invoke(IPC_CHANNELS.aiMarkTeamStageSeen, target, id, stageIndex),
    activeTeamExecutions: () => ipcRenderer.invoke(IPC_CHANNELS.aiActiveTeamExecutions),
    teamPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.aiTeamPreferences),
    setTeamPreferences: (input) => ipcRenderer.invoke(IPC_CHANNELS.aiSetTeamPreferences, input),
  },
  processes: {
    overview: () => ipcRenderer.invoke(IPC_CHANNELS.processesOverview),
  },
  appBuilds: {
    overview: (input) => ipcRenderer.invoke(IPC_CHANNELS.appBuildsOverview, input),
    accountOverview: () => ipcRenderer.invoke(IPC_CHANNELS.appBuildsAccountOverview),
    list: (input) => ipcRenderer.invoke(IPC_CHANNELS.appBuildsList, input),
    start: (input) => ipcRenderer.invoke(IPC_CHANNELS.appBuildsStart, input),
    refresh: (buildId) => ipcRenderer.invoke(IPC_CHANNELS.appBuildsRefresh, buildId),
    setValidation: (input) => ipcRenderer.invoke(IPC_CHANNELS.appBuildsSetValidation, input),
    download: (buildId, suggestedName) =>
      ipcRenderer.invoke(IPC_CHANNELS.appBuildsDownload, buildId, suggestedName),
    openPage: (url) => ipcRenderer.invoke(IPC_CHANNELS.appBuildsOpenPage, url),
    setToken: (token) => ipcRenderer.invoke(IPC_CHANNELS.appBuildsSetToken, token),
    removeToken: () => ipcRenderer.invoke(IPC_CHANNELS.appBuildsRemoveToken),
  },
  teamRequests: {
    options: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.teamRequestsOptions, { projectId }),
    list: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.teamRequestsList, { projectId }),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.teamRequestsCreate, input),
    update: (input) => ipcRenderer.invoke(IPC_CHANNELS.teamRequestsUpdate, input),
    remove: (id) => ipcRenderer.invoke(IPC_CHANNELS.teamRequestsRemove, id),
    analyze: (input) => ipcRenderer.invoke(IPC_CHANNELS.teamRequestsAnalyze, input),
    cancel: (id) => ipcRenderer.invoke(IPC_CHANNELS.teamRequestsCancel, id),
    execute: (input) => ipcRenderer.invoke(IPC_CHANNELS.teamRequestsExecute, input),
  },
  worktrees: {
    list: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.worktreesList, { projectId }),
    merge: (worktreeId) => ipcRenderer.invoke(IPC_CHANNELS.worktreesMerge, { worktreeId }),
    remove: (input) => ipcRenderer.invoke(IPC_CHANNELS.worktreesRemove, input),
    openTerminal: (worktreeId) =>
      ipcRenderer.invoke(IPC_CHANNELS.worktreesOpenTerminal, { worktreeId }),
  },
  app: {
    info: () => ipcRenderer.invoke(IPC_CHANNELS.appInfo),
    copyText: (text, target) => ipcRenderer.invoke(IPC_CHANNELS.copyText, text, target),
    saveText: (suggestedName, text) =>
      ipcRenderer.invoke(IPC_CHANNELS.saveText, suggestedName, text),
    readText: (target) => ipcRenderer.invoke(IPC_CHANNELS.readText, target),
    setTerminalShortcuts: (enabled) =>
      ipcRenderer.invoke(IPC_CHANNELS.appSetTerminalShortcuts, enabled),
    setUnsavedFiles: (count) => ipcRenderer.invoke(IPC_CHANNELS.appSetUnsavedFiles, count),
    onCommand: (listener) => subscribe<AppCommand>(IPC_EVENT_CHANNELS.appCommand, listener),
    onEngineRestarted: (listener) =>
      subscribe<undefined>(IPC_EVENT_CHANNELS.engineRestarted, () => listener()),
  },
};

contextBridge.exposeInMainWorld('atlas', api);
