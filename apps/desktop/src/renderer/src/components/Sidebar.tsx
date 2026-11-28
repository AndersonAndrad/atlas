import {
  Activity,
  Bot,
  Boxes,
  ChartColumn,
  Database,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  KeyRound,
  ListChecks,
  NotebookTabs,
  Puzzle,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  SquareCode,
  Smartphone,
  SquareTerminal,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { APP_DISPLAY_NAME } from '@atlas/contracts';
import atlasLogo from '@/assets/atlas-logo.svg';
import { useLastPullRequests } from '@/hosting/hooks/useLastPullRequests';
import { cn } from '@/lib/utils';

export type AppView =
  | 'projects'
  | 'hub'
  | 'terminals'
  | 'editor'
  | 'git'
  | 'pull-requests'
  | 'app-builds'
  | 'preflight'
  | 'operations'
  | 'containers'
  | 'api'
  | 'extensions'
  | 'context'
  | 'sessions'
  | 'team'
  | 'skills'
  | 'quick-commands'
  | 'usage'
  | 'settings';

interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  view?: AppView;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'projects', label: 'Projects', icon: FolderGit2, view: 'projects' },
  { id: 'hub', label: 'Project Hub', icon: NotebookTabs, view: 'hub' },
  { id: 'terminals', label: 'Terminals', icon: SquareTerminal, view: 'terminals' },
  { id: 'editor', label: 'Editor', icon: SquareCode, view: 'editor' },
  { id: 'git', label: 'Git', icon: GitBranch, view: 'git' },
  { id: 'pull-requests', label: 'Pull requests', icon: GitPullRequest, view: 'pull-requests' },
  { id: 'app-builds', label: 'App Builds', icon: Smartphone, view: 'app-builds' },
  { id: 'preflight', label: 'Preflight', icon: ShieldCheck, view: 'preflight' },
  { id: 'operations', label: 'Operations', icon: Activity, view: 'operations' },
  { id: 'containers', label: 'Containers', icon: Boxes, view: 'containers' },
  { id: 'api', label: 'API', icon: Send, view: 'api' },
  { id: 'extensions', label: 'Extensions', icon: Puzzle, view: 'extensions' },
  { id: 'context', label: 'Context', icon: Database, view: 'context' },
  { id: 'sessions', label: 'Sessions', icon: ListChecks, view: 'sessions' },
  { id: 'team', label: 'AI Team', icon: Bot, view: 'team' },
  { id: 'skills', label: 'Skills', icon: Sparkles, view: 'skills' },
  { id: 'quick-commands', label: 'Quick commands', icon: Zap, view: 'quick-commands' },
  { id: 'accounts', label: 'Accounts', icon: KeyRound },
  { id: 'usage', label: 'Usage', icon: ChartColumn, view: 'usage' },
  { id: 'settings', label: 'Settings', icon: Settings, view: 'settings' },
];

interface SidebarProps {
  view: AppView;
  onNavigate: (view: AppView) => void;
  /** e.g. "v0.4.0-dev"; comes from the build, never hardcoded. */
  version: string | null;
  onAbout: () => void;
}

/** Pull requests waiting for the user's review in the last refresh (PLAN-064 Q4). */
function useReviewRequestCount(): number {
  const { scan } = useLastPullRequests();
  return (scan?.pullRequests ?? []).filter(
    (pullRequest) => pullRequest.relation === 'REVIEW_REQUESTED',
  ).length;
}

export function Sidebar({ view, onNavigate, version, onAbout }: SidebarProps) {
  const reviewRequests = useReviewRequestCount();
  return (
    <nav
      className="bg-sidebar text-sidebar-foreground border-sidebar-border flex w-14 shrink-0 flex-col border-r lg:w-48"
      aria-label="Main navigation"
    >
      <div className="flex h-12 items-center gap-2 px-3" aria-label={APP_DISPLAY_NAME}>
        {/* The artwork is 2:1 with empty margins; cover keeps its centered mark. */}
        <img
          src={atlasLogo}
          alt=""
          className="size-8 shrink-0 object-cover"
          data-testid="atlas-logo"
          draggable={false}
        />
        <span className="hidden font-semibold tracking-wide lg:inline">{APP_DISPLAY_NAME}</span>
      </div>
      <ul className="flex flex-col gap-0.5 p-2">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = item.view !== undefined && item.view === view;
          const count = item.id === 'pull-requests' ? reviewRequests : 0;
          const countLabel =
            count === 1
              ? '1 pull request waits for your review'
              : `${count} pull requests wait for your review`;
          return (
            <li key={item.id}>
              {item.view !== undefined ? (
                <button
                  type="button"
                  className={cn(
                    'hover:bg-sidebar-accent focus-visible:ring-sidebar-ring flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left outline-none focus-visible:ring-2',
                    active && 'bg-sidebar-accent text-sidebar-accent-foreground font-medium',
                  )}
                  aria-current={active ? 'page' : undefined}
                  title={count > 0 ? `${item.label}: ${countLabel}` : item.label}
                  onClick={() => onNavigate(item.view!)}
                >
                  <span className="relative shrink-0">
                    <Icon className="size-4" aria-hidden="true" />
                    {count > 0 && (
                      <span
                        className="bg-primary text-primary-foreground absolute -top-1.5 -right-2 min-w-3.5 rounded-full px-1 text-center text-[9px] leading-3.5 font-semibold lg:hidden"
                        aria-hidden="true"
                      >
                        {count > 99 ? '99+' : count}
                      </span>
                    )}
                  </span>
                  <span className="hidden truncate lg:inline">{item.label}</span>
                  <span className="sr-only lg:hidden">{item.label}</span>
                  {count > 0 && (
                    <>
                      <span
                        className="bg-primary text-primary-foreground ml-auto hidden min-w-5 rounded-full px-1.5 text-center text-[10px] leading-4 font-semibold lg:inline"
                        aria-hidden="true"
                        data-testid="pull-requests-review-count"
                      >
                        {count > 99 ? '99+' : count}
                      </span>
                      <span className="sr-only">: {countLabel}</span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  className="text-muted-foreground flex h-9 w-full cursor-not-allowed items-center gap-2.5 rounded-md px-2.5 text-left opacity-60"
                  disabled
                  title={`${item.label} — not available yet`}
                  aria-label={`${item.label} (not available yet)`}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  <span className="hidden truncate lg:inline">{item.label}</span>
                  <span className="ml-auto hidden text-[10px] tracking-wide uppercase lg:inline">
                    Soon
                  </span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {version && (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground mt-auto px-3 py-2 text-left text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          onClick={onAbout}
          title={`About ${APP_DISPLAY_NAME}`}
          data-testid="sidebar-version"
        >
          <span className="hidden lg:inline">{APP_DISPLAY_NAME} </span>
          {version}
        </button>
      )}
    </nav>
  );
}
