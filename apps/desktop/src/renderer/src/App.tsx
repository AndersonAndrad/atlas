import { UNGROUPED_WORKSPACE, type AtlasNotification } from '@atlas/contracts';
import type { AppCommand } from '@atlas/contracts/ipc';
import { X } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, unwrap } from './api';
import { AboutDialog } from './components/AboutDialog';
import { NewMenu } from './app-bar/components/NewMenu';
import { ProjectSwitcher } from './app-bar/components/ProjectSwitcher';
import { QuickCommandsMenu } from './app-bar/components/QuickCommandsMenu';
import { ProjectFormDialog } from './components/ProjectFormDialog';
import { ProjectsView } from './components/ProjectsView';
import { ProjectHubView } from './hub/components/ProjectHubView';
import { EditorView } from './editor/components/EditorView';
import { onOpenInEditor, type EditorOpenTarget } from './editor/navigation';
import { onHubNavigation, type HubNavigation } from './audit/navigation';
import { SettingsView } from './components/SettingsView';
import { GitView, type GitOpenRequest } from './git/components/GitView';
import { PullRequestsView } from './hosting/components/PullRequestsView';
import { TeamView } from './team/components/TeamView';
import { AgentsView, type AgentsOpenRequest } from './agents/components/AgentsView';
import { onOpenInAgents } from './agents/navigation';
import { AppBuildsView } from './app-builds/components/AppBuildsView';
import { ProcessesButton } from './processes/components/ProcessesDrawer';
import { ContextView, type ContextOpenRequest } from './context/components/ContextView';
import { SkillsView } from './skills/components/SkillsView';
import { UsageView } from './usage/components/UsageView';
import { PreflightView, type PreflightOpenRequest } from './preflight/components/PreflightView';
import { QuickCommandsView } from './quick-commands/components/QuickCommandsView';
import { OperationsView, type OperationsOpenRequest } from './operations/components/OperationsView';
import { onOpenOperationsJob } from './operations/navigation';
import { OperationsIndicator } from './operations/components/OperationsIndicator';
import { NotificationCenter } from './notifications/components/NotificationCenter';
import { Toaster } from './notifications/components/Toaster';
import { useNotifications } from './notifications/useNotifications';
import { Button } from './components/ui/button';
import { Sidebar, type AppView } from './components/Sidebar';
import { TooltipProvider } from './components/ui/tooltip';
import { useAppInfo, versionLabel } from './hooks/useAppInfo';
import { useProjects } from './hooks/useProjects';
import { SessionsView } from './sessions/components/SessionsView';
import {
  TerminalsView,
  type ProjectsNavigationRequest,
  type TerminalOpenRequest,
} from './terminal/components/TerminalsView';
import { useTerminalGroups } from './terminal/hooks/useTerminalGroups';
import { useTerminalPreferences } from './terminal/hooks/useTerminalPreferences';
import { runningSessionCount, useTerminalSessions } from './terminal/hooks/useTerminalSessions';

type CommandHandler = (command: AppCommand) => void;

// Loaded on first use: Docker is optional (SDD-013 §17).
const ContainersView = lazy(() =>
  import('./docker/components/ContainersView').then((module) => ({
    default: module.ContainersView,
  })),
);

// Loaded on first use, with Monaco only when a body or response is shown (SDD-014).
const ApiWorkbenchView = lazy(() =>
  import('./api-workbench/components/ApiWorkbenchView').then((module) => ({
    default: module.ApiWorkbenchView,
  })),
);

// Loaded on first use (SDD-015 §18): ATLAS works the same without extensions.
const ExtensionsView = lazy(() =>
  import('./extensions/components/ExtensionsView').then((module) => ({
    default: module.ExtensionsView,
  })),
);

export function App() {
  const [view, setView] = useState<AppView>('projects');
  const [aboutOpen, setAboutOpen] = useState(false);
  /** "New project…" from the upper toolbar: the same form as the Projects view. */
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  /** The terminal group shown in the Terminals view, named in the upper toolbar. */
  const [terminalWorkspace, setTerminalWorkspace] = useState<string>(UNGROUPED_WORKSPACE);
  /** Terminal groups panel hidden with its shortcut; kept while ATLAS is open (PLAN-090). */
  const [terminalSidebarHidden, setTerminalSidebarHidden] = useState(false);
  const [openRequest, setOpenRequest] = useState<TerminalOpenRequest | null>(null);
  /** Project palette or drawer asked from the menu; shown by the Terminals view (PLAN-052). */
  const [projectsRequest, setProjectsRequest] = useState<ProjectsNavigationRequest | null>(null);
  const [sessionRequest, setSessionRequest] = useState<{
    projectId: string | null;
    nonce: number;
  } | null>(null);
  const [showSession, setShowSession] = useState<{ sessionId: string; nonce: number } | null>(null);
  const [gitRequest, setGitRequest] = useState<GitOpenRequest | null>(null);
  const [contextRequest, setContextRequest] = useState<ContextOpenRequest | null>(null);
  const [preflightRequest, setPreflightRequest] = useState<PreflightOpenRequest | null>(null);
  const [operationsRequest, setOperationsRequest] = useState<OperationsOpenRequest | null>(null);
  const [agentsRequest, setAgentsRequest] = useState<AgentsOpenRequest | null>(null);
  const [hubRequest, setHubRequest] = useState<(HubNavigation & { nonce: number }) | null>(null);
  const [editorRequest, setEditorRequest] = useState<(EditorOpenTarget & { nonce: number }) | null>(
    null,
  );
  // Mounted on first use and then kept, so unsaved editor buffers survive switching views.
  const [editorMounted, setEditorMounted] = useState(false);
  if (view === 'editor' && !editorMounted) setEditorMounted(true);
  // Kept mounted like the editor: open requests and secret values typed in them survive
  // switching views (PLAN-042 Q1).
  const [apiMounted, setApiMounted] = useState(false);
  if (view === 'api' && !apiMounted) setApiMounted(true);
  const projects = useProjects();
  const terminals = useTerminalSessions();
  const groups = useTerminalGroups();
  const preferences = useTerminalPreferences();
  const info = useAppInfo();
  const projectNames = useMemo(
    () => new Map((projects.items ?? []).map((item) => [item.project.id, item.project.name])),
    [projects.items],
  );
  const notifications = useNotifications();
  /** Shown when a notification's target no longer exists (FR-908). */
  const [notice, setNotice] = useState<string | null>(null);

  // Menu commands go to the terminal workspace while it is shown. A command that
  // opens a terminal from another view switches to Terminals and is replayed there.
  const handlers = useRef(new Set<CommandHandler>());
  const pendingCommand = useRef<AppCommand | null>(null);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  /** Terminal commands go to the workspace; New terminal from another view switches first. */
  const dispatchTerminalCommand = useCallback((command: AppCommand) => {
    if (viewRef.current === 'terminals') {
      for (const handler of handlers.current) handler(command);
    } else if (command === 'terminal.new') {
      pendingCommand.current = command;
      setView('terminals');
    }
  }, []);

  const subscribeCommands = useCallback((handler: CommandHandler) => {
    handlers.current.add(handler);
    const pending = pendingCommand.current;
    if (pending !== null) {
      pendingCommand.current = null;
      queueMicrotask(() => handler(pending));
    }
    return () => {
      handlers.current.delete(handler);
    };
  }, []);

  useEffect(
    () =>
      api().app.onCommand((command) => {
        switch (command) {
          case 'view.projects':
            setView('projects');
            return;
          case 'view.terminals':
            setView('terminals');
            return;
          case 'view.sessions':
            setView('sessions');
            return;
          case 'view.git':
            setView('git');
            return;
          case 'app.settings':
            setView('settings');
            return;
          case 'app.about':
            setAboutOpen(true);
            return;
          case 'projects.palette':
          case 'projects.drawer':
            setProjectsRequest({
              surface: command === 'projects.palette' ? 'palette' : 'drawer',
              nonce: Date.now(),
            });
            setView('terminals');
            return;
          case 'terminal.toggleSidebar':
            // Only where the panel can be seen, so it never changes unnoticed.
            if (viewRef.current === 'terminals') setTerminalSidebarHidden((hidden) => !hidden);
            return;
          default:
            break;
        }
        dispatchTerminalCommand(command);
      }),
    [dispatchTerminalCommand],
  );

  const openTerminal = (projectId: string) => {
    void projects.select(projectId);
    setOpenRequest({ projectId, nonce: Date.now() });
    setView('terminals');
  };

  /** Runs a project's quick command in a new terminal (upper toolbar). */
  const runQuickCommand = (projectId: string | null, commandId: string) => {
    setOpenRequest({ projectId, commandId, nonce: Date.now() });
    setView('terminals');
  };

  const openProjectDetails = (projectId: string) => {
    void projects.select(projectId);
    setView('projects');
  };

  /** Shows an existing terminal, e.g. the one a task execution runs in. */
  const showTerminal = (terminalId: string) => {
    setOpenRequest({ terminalId, nonce: Date.now() });
    setView('terminals');
  };

  const clearOpenRequest = useCallback(() => setOpenRequest(null), []);
  const clearProjectsRequest = useCallback(() => setProjectsRequest(null), []);
  const clearGitRequest = useCallback(() => setGitRequest(null), []);
  const clearContextRequest = useCallback(() => setContextRequest(null), []);
  const openContext = (request: Omit<ContextOpenRequest, 'nonce'>) => {
    setContextRequest({ ...request, nonce: Date.now() });
    setView('context');
  };
  const openGit = (target: Omit<GitOpenRequest, 'nonce'>) => {
    setGitRequest({ ...target, nonce: Date.now() });
    setView('git');
  };
  const clearSessionRequest = useCallback(() => setSessionRequest(null), []);
  const clearPreflightRequest = useCallback(() => setPreflightRequest(null), []);
  const clearOperationsRequest = useCallback(() => setOperationsRequest(null), []);
  // "View in Operations" from any view that submitted a background job (SDD-025).
  useEffect(
    () =>
      onOpenOperationsJob((jobId) => {
        setOperationsRequest({ jobId, nonce: Date.now() });
        setView('operations');
      }),
    [],
  );
  // "Analyze project…" from the Projects drawer or palette opens the Hub's audits (SDD-026).
  useEffect(
    () =>
      onHubNavigation((request) => {
        setHubRequest({ ...request, nonce: Date.now() });
        setView('hub');
      }),
    [],
  );
  // Evidence of an audit finding opens in the code editor.
  useEffect(
    () =>
      onOpenInEditor((target) => {
        setEditorRequest({ ...target, nonce: Date.now() });
        setView('editor');
      }),
    [],
  );
  const clearEditorRequest = useCallback(() => setEditorRequest(null), []);
  // "Open in Agents" from AI Team and task views opens the console (SDD-028 C).
  useEffect(
    () =>
      onOpenInAgents((target) => {
        setAgentsRequest({ ...target, nonce: Date.now() });
        setView('agents');
      }),
    [],
  );
  const clearAgentsRequest = useCallback(() => setAgentsRequest(null), []);
  const openPreflight = (target: Omit<PreflightOpenRequest, 'nonce'>) => {
    setPreflightRequest({ ...target, nonce: Date.now() });
    setView('preflight');
  };

  /** Opens what a notification is about, after checking it still exists. */
  const openNotification = async (notification: AtlasNotification) => {
    setNotice(null);
    if (!notification.read) void notifications.markRead(notification.id);
    const action = notification.action;
    if (action === null) return;
    try {
      if (action.type === 'git-operation') {
        const repositories = await unwrap(api().git.repositories());
        if (!repositories.some((entry) => entry.repositoryRoot === action.repositoryRoot)) {
          setNotice('The repository of this notification is no longer available in ATLAS.');
          return;
        }
        openGit({ repositoryRoot: action.repositoryRoot, operations: true });
        return;
      }
      if (action.type === 'background-job') {
        await unwrap(api().jobs.get(action.jobId));
        setOperationsRequest({ jobId: action.jobId, nonce: Date.now() });
        setView('operations');
        return;
      }
      if (action.type === 'task-execution') {
        const target = action.projectId
          ? { projectId: action.projectId }
          : { workspacePath: action.workspacePath! };
        // Throws when the task (and so its executions) no longer exists.
        await unwrap(api().ai.taskExecutions(target, action.taskId));
        openContext({
          action: 'task',
          taskId: action.taskId,
          ...(action.projectId ? { projectId: action.projectId } : {}),
          ...(action.workspacePath ? { workspacePath: action.workspacePath } : {}),
        });
        return;
      }
      if (action.type === 'app-build') {
        // The build list lives in the App Builds view.
        setView('app-builds');
        return;
      }
      if (action.type === 'pull-requests') {
        // The list lives in the Pull requests view; nothing to check first.
        setView('pull-requests');
        return;
      }
      if (action.type === 'agents-console') {
        // A team member that needs attention (SDD-028). The console checks the team is still
        // listed and falls back to its grid with a notice.
        setAgentsRequest({
          teamExecutionId: action.teamExecutionId,
          stageIndex: action.stageIndex,
          nonce: Date.now(),
        });
        setView('agents');
        return;
      }
      await unwrap(api().preflight.run(action.runId));
      openPreflight({ workspaceId: action.workspaceId, runId: action.runId });
    } catch {
      setNotice('What this notification refers to no longer exists.');
    }
  };

  // A clicked system notification opens its target like the bell (SDD-009 Milestone B).
  const openNotificationRef = useRef(openNotification);
  useEffect(() => {
    openNotificationRef.current = openNotification;
  });
  useEffect(
    () =>
      api().notifications.onActivated(
        (notification) => void openNotificationRef.current(notification),
      ),
    [],
  );

  const newSession = (projectId: string) => {
    setSessionRequest({ projectId, nonce: Date.now() });
    setView('sessions');
  };

  return (
    <TooltipProvider delayDuration={400}>
      <div className="flex h-full min-w-0">
        <Sidebar
          view={view}
          onNavigate={setView}
          version={info ? versionLabel(info) : null}
          onAbout={() => setAboutOpen(true)}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            className="flex h-10 shrink-0 items-center gap-2 border-b px-2 sm:px-3"
            data-testid="app-bar"
          >
            <div
              className="flex min-w-0 flex-1 items-center gap-0.5"
              role="toolbar"
              aria-label="Project and creation"
            >
              <ProcessesButton
                actions={{
                  onOpenTerminal: showTerminal,
                  onOpenJob: (jobId) => {
                    setOperationsRequest({ jobId, nonce: Date.now() });
                    setView('operations');
                  },
                  onOpenTask: (projectId, taskId) =>
                    openContext({ ...(projectId ? { projectId } : {}), action: 'task', taskId }),
                  onOpenGitOperations: (repositoryRoot) =>
                    openGit({ repositoryRoot, operations: true }),
                }}
              />
              <ProjectSwitcher
                projects={projects}
                sessions={terminals.sessions ?? []}
                groupName={
                  view === 'terminals'
                    ? (groups.groups?.find((group) => group.id === terminalWorkspace)?.name ??
                      'Ungrouped')
                    : null
                }
                onShowTerminal={showTerminal}
                onNewTerminal={openTerminal}
                onProjectDetails={openProjectDetails}
                onRunQuickCommand={runQuickCommand}
                onNewProject={() => setNewProjectOpen(true)}
              />
              <NewMenu
                selected={projects.selected}
                onNewTerminal={() => dispatchTerminalCommand('terminal.new')}
                onNewProjectTerminal={openTerminal}
                onNewProject={() => setNewProjectOpen(true)}
                onNewGroup={() => {
                  setOpenRequest({ action: 'create-group', nonce: Date.now() });
                  setView('terminals');
                }}
              />
              <QuickCommandsMenu
                selected={projects.selected}
                onRun={runQuickCommand}
                onManage={() => setView('quick-commands')}
              />
            </div>
            {notice && (
              <p
                className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs"
                role="alert"
                data-testid="app-notice"
              >
                <span className="truncate">{notice}</span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Dismiss message"
                  onClick={() => setNotice(null)}
                >
                  <X />
                </Button>
              </p>
            )}
            <OperationsIndicator onOpen={() => setView('operations')} />
            <NotificationCenter state={notifications} onOpen={openNotification} />
          </div>
          <div className="flex min-h-0 min-w-0 flex-1">
            {view === 'projects' && (
              <ProjectsView
                projects={projects}
                runningTerminals={(projectId) => runningSessionCount(terminals.sessions, projectId)}
                onOpenTerminal={openTerminal}
                onNewSession={newSession}
                onOpenGit={(projectId) => openGit({ projectId })}
                onOpenContext={(projectId) => openContext({ projectId, action: 'view' })}
                onOpenPreflight={(projectId) => openPreflight({ projectId })}
                onProjectRemoved={() => void terminals.reload()}
              />
            )}
            {view === 'hub' && (
              <ProjectHubView
                projects={projects}
                onOpenSession={(sessionId) => {
                  setShowSession({ sessionId, nonce: Date.now() });
                  setView('sessions');
                }}
                onOpenGit={(projectId) => openGit({ projectId })}
                onOpenTerminal={showTerminal}
                onContextAction={(request) => openContext(request)}
                hubRequest={hubRequest}
              />
            )}
            {view === 'terminals' && (
              <TerminalsView
                projects={projects}
                terminals={terminals}
                groups={groups}
                preferences={preferences}
                workspace={terminalWorkspace}
                onWorkspaceChange={setTerminalWorkspace}
                sidebarHidden={terminalSidebarHidden}
                openRequest={openRequest}
                onOpenRequestHandled={clearOpenRequest}
                projectsRequest={projectsRequest}
                onProjectsRequestHandled={clearProjectsRequest}
                subscribeCommands={subscribeCommands}
                onOpenGit={(terminalId, options) => openGit({ terminalId, ...options })}
                onOpenPreflight={(terminalId) => openPreflight({ terminalId })}
                onContextAction={(terminalId, { action, provider }) =>
                  openContext({ terminalId, action, ...(provider ? { provider } : {}) })
                }
              />
            )}
            {view === 'agents' && (
              <AgentsView
                projectNames={projectNames}
                sessions={terminals.sessions}
                groups={groups.groups}
                preferences={preferences.preferences}
                request={agentsRequest}
                onRequestHandled={clearAgentsRequest}
                onOpenTerminal={showTerminal}
                onOpenGit={(terminalId, options) => openGit({ terminalId, ...options })}
                onOpenPreflight={(terminalId) => openPreflight({ terminalId })}
                onContextAction={(terminalId, { action, provider }) =>
                  openContext({ terminalId, action, ...(provider ? { provider } : {}) })
                }
                onProjectInfo={(projectId) => {
                  if (projectId !== null) void projects.select(projectId);
                  setView('projects');
                }}
              />
            )}
            {editorMounted && (
              <EditorView
                visible={view === 'editor'}
                projects={projects}
                terminals={terminals}
                terminalPreferences={preferences.preferences}
                onOpenGit={(terminalId, options) => openGit({ terminalId, ...options })}
                onOpenPreflight={(terminalId) => openPreflight({ terminalId })}
                onContextAction={(terminalId, { action, provider }) =>
                  openContext({ terminalId, action, ...(provider ? { provider } : {}) })
                }
                onOpenProjects={() => setView('projects')}
                openRequest={editorRequest}
                onOpenRequestHandled={clearEditorRequest}
              />
            )}
            {view === 'git' && (
              <GitView
                request={gitRequest}
                onRequestHandled={clearGitRequest}
                onOpenPreflight={(projectId) => openPreflight({ projectId })}
              />
            )}
            {view === 'pull-requests' && <PullRequestsView />}
            {view === 'app-builds' && <AppBuildsView projects={projects} />}
            {view === 'team' && (
              <TeamView
                projects={projects}
                onOpenTask={(projectId, taskId) =>
                  openContext({ projectId, action: 'task', taskId })
                }
                onOpenGit={(repositoryRoot) => openGit({ repositoryRoot })}
              />
            )}
            {view === 'preflight' && (
              <PreflightView
                projects={projects.items ?? []}
                request={preflightRequest}
                onRequestHandled={clearPreflightRequest}
              />
            )}
            {view === 'operations' && (
              <OperationsView
                projects={projects.items ?? []}
                request={operationsRequest}
                onRequestHandled={clearOperationsRequest}
                onOpenPreflightRun={(workspaceId, runId) => openPreflight({ workspaceId, runId })}
                onOpenGitOperations={(repositoryRoot) =>
                  openGit({ repositoryRoot, operations: true })
                }
                onOpenProject={(projectId) => {
                  void projects.select(projectId);
                  setView('projects');
                }}
              />
            )}
            {view === 'containers' && (
              <Suspense fallback={<p className="text-muted-foreground p-4 text-sm">Loading…</p>}>
                <ContainersView
                  onTerminalOpened={() => {
                    void terminals.reload();
                    setView('terminals');
                  }}
                />
              </Suspense>
            )}
            {apiMounted && (
              <Suspense
                fallback={
                  view === 'api' ? (
                    <p className="text-muted-foreground p-4 text-sm">Loading…</p>
                  ) : null
                }
              >
                <ApiWorkbenchView
                  visible={view === 'api'}
                  projects={projects.items ?? []}
                  projectId={projects.selectedId}
                />
              </Suspense>
            )}
            {view === 'extensions' && (
              <Suspense fallback={<p className="text-muted-foreground p-4 text-sm">Loading…</p>}>
                <ExtensionsView projects={projects.items ?? []} projectId={projects.selectedId} />
              </Suspense>
            )}
            {view === 'context' && (
              <ContextView
                projects={projects.items ?? []}
                request={contextRequest}
                onRequestHandled={clearContextRequest}
                onAiStarted={(terminalId) => {
                  void terminals.reload();
                  showTerminal(terminalId);
                }}
                onOpenTerminal={(terminalId) => {
                  void terminals.reload();
                  showTerminal(terminalId);
                }}
              />
            )}
            {view === 'sessions' && (
              <SessionsView
                projects={projects}
                createRequest={sessionRequest}
                onCreateRequestHandled={clearSessionRequest}
                onOpenPreflight={(projectId) => openPreflight({ projectId })}
                showRequest={showSession}
              />
            )}
            {view === 'skills' && <SkillsView projects={projects.items ?? []} />}
            {view === 'quick-commands' && <QuickCommandsView projects={projects.items ?? []} />}
            {view === 'usage' && <UsageView />}
            {view === 'settings' && <SettingsView preferences={preferences} />}
          </div>
        </div>
      </div>
      <Toaster
        toasts={notifications.toasts}
        onOpen={(notification) => void openNotification(notification)}
        onDismiss={notifications.dismissToast}
      />
      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
      {newProjectOpen && (
        <ProjectFormDialog
          onClose={() => setNewProjectOpen(false)}
          onSaved={(project) => {
            setNewProjectOpen(false);
            void projects.select(project.id);
          }}
        />
      )}
    </TooltipProvider>
  );
}
