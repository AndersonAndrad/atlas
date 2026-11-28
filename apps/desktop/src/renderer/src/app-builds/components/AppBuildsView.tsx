import {
  ACCOUNT_APPS_MAX,
  type AccountExpoApp,
  type AppBuild,
  type AppBuildsAccountOverview,
} from '@atlas/contracts';
import {
  Download,
  ExternalLink,
  KeyRound,
  Plus,
  QrCode as QrIcon,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { relativeTime } from '@/components/git/git-format';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { useProjects } from '@/hooks/useProjects';
import { cn } from '@/lib/utils';
import { onTerminalLifecycle } from '@/terminal/state/terminal-events';
import {
  STATUS_LABELS,
  accountLabel,
  appKey,
  artifactFileName,
  groupAppsByProject,
  pickApp,
  skippedProjectsLabel,
  statusTone,
  validated,
  versionLabel,
} from '../format';
import { QrCode } from './QrCode';

function Checklist({ build, onSaved }: { build: AppBuild; onSaved: (build: AppBuild) => void }) {
  const [installed, setInstalled] = useState(build.validation?.installed ?? false);
  const [tested, setTested] = useState(build.validation?.tested ?? false);
  const [versionChecked, setVersionChecked] = useState(build.validation?.versionChecked ?? false);
  const [note, setNote] = useState(build.validation?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items: [string, boolean, (value: boolean) => void][] = [
    ['Installed on a device', installed, setInstalled],
    ['Tested the main flows', tested, setTested],
    [
      `Version checked${versionLabel(build) ? ` (${versionLabel(build)})` : ''}`,
      versionChecked,
      setVersionChecked,
    ],
  ];
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await unwrap(
          api().appBuilds.setValidation({
            buildId: build.id,
            installed,
            tested,
            versionChecked,
            note: note.trim() === '' ? null : note.trim(),
          }),
        ),
      );
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="flex flex-col gap-2"
      aria-label="Validation before the store"
      data-testid="app-build-checklist"
    >
      <h4 className="text-sm font-medium">Validation before the store</h4>
      {items.map(([label, checked, set], index) => (
        <div key={label} className="flex items-center gap-2">
          <Checkbox
            id={`${build.id}-check-${index}`}
            checked={checked}
            onCheckedChange={(value) => set(value === true)}
          />
          <Label htmlFor={`${build.id}-check-${index}`} className="font-normal">
            {label}
          </Label>
        </div>
      ))}
      <Textarea
        value={note}
        onChange={(event) => setNote(event.target.value)}
        maxLength={1000}
        placeholder="Notes (optional): devices, what was tested, issues found"
        aria-label="Validation notes"
        className="min-h-16 text-xs"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={busy}
          onClick={() => void save()}
          data-testid="app-build-checklist-save"
        >
          Save validation
        </Button>
        {build.validation && (
          <span className="text-muted-foreground text-xs">
            Marked by {build.validation.updatedBy} {relativeTime(build.validation.updatedAt)}
          </span>
        )}
      </div>
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function BuildCard({
  build,
  appName,
  expanded,
  onToggle,
  onChanged,
}: {
  build: AppBuild;
  appName: string;
  expanded: boolean;
  onToggle: () => void;
  onChanged: (build: AppBuild) => void;
}) {
  const [showQr, setShowQr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const tone = statusTone(build.status);
  const qrTarget = build.pageUrl ?? build.artifactUrl;

  const act = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await work();
      if (text !== null) setMessage({ tone: 'ok', text });
    } catch (caught) {
      setMessage({ tone: 'error', text: errorMessage(caught) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      className="flex flex-col gap-2 rounded-lg border p-3"
      data-testid="app-build"
      data-status={build.status}
    >
      <button
        type="button"
        className="flex w-full flex-wrap items-center gap-2 text-left outline-none focus-visible:ring-2"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        <Smartphone className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
        <span className="text-sm font-medium">
          {build.platform === 'ANDROID' ? 'Android' : 'iOS'}
          {build.profile && ` · ${build.profile}`}
          {versionLabel(build) && ` · ${versionLabel(build)}`}
        </span>
        <Badge
          variant="outline"
          className={cn(
            tone === 'ok' && 'border-success/40 text-success',
            tone === 'problem' && 'border-destructive/40 text-destructive',
          )}
          data-testid="app-build-status"
        >
          {STATUS_LABELS[build.status]}
        </Badge>
        {validated(build) && <Badge variant="outline">Validated</Badge>}
        <span className="text-muted-foreground ml-auto text-xs" title={build.createdAt}>
          {relativeTime(build.createdAt)}
        </span>
      </button>
      {build.gitCommitHash && (
        <p className="text-muted-foreground truncate font-mono text-xs">
          {build.gitCommitHash.slice(0, 8)}
          {build.gitCommitMessage && ` · ${build.gitCommitMessage}`}
        </p>
      )}
      {build.status === 'ERRORED' && build.errorMessage && (
        <p className="text-destructive text-xs">{build.errorMessage}</p>
      )}
      {expanded && (
        <div className="flex flex-col gap-3 border-t pt-3">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy || build.pageUrl === null}
              onClick={() =>
                void act(async () => (await unwrap(api().appBuilds.openPage(build.pageUrl!)), null))
              }
            >
              <ExternalLink />
              Open build page
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || qrTarget === null}
              onClick={() => setShowQr((value) => !value)}
              aria-pressed={showQr}
            >
              <QrIcon />
              QR code
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || build.status !== 'FINISHED' || build.artifactUrl === null}
              onClick={() =>
                void act(async () => {
                  const saved = await unwrap(
                    api().appBuilds.download(build.id, artifactFileName(build, appName)),
                  );
                  return saved === null
                    ? null
                    : `Saved ${saved.path} · ${(saved.bytes / 1024 / 1024).toFixed(1)} MB · SHA-256 ${saved.sha256}`;
                })
              }
              data-testid="app-build-download"
            >
              <Download />
              Download
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  onChanged(await unwrap(api().appBuilds.refresh(build.id)));
                  return null;
                })
              }
            >
              <RefreshCw className={cn(busy && 'animate-spin')} />
              Check now
            </Button>
          </div>
          {showQr && qrTarget !== null && (
            <div className="flex flex-col items-start gap-1">
              <QrCode value={qrTarget} label={`QR code to install ${appName}`} />
              <span className="text-muted-foreground text-xs">
                Scan with the phone to{' '}
                {build.pageUrl ? 'open the build page and install it' : 'download the file'}.
              </span>
            </div>
          )}
          {message && (
            <p
              className={cn(
                'text-xs break-all',
                message.tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
              )}
              role="status"
              data-testid="app-build-message"
            >
              {message.text}
            </p>
          )}
          {build.status === 'FINISHED' && (
            <Checklist
              key={build.validation?.updatedAt ?? 'new'}
              build={build}
              onSaved={onChanged}
            />
          )}
        </div>
      )}
    </li>
  );
}

/**
 * App Builds (PLAN-069, account-first since PLAN-073): the `eas` CLI and the Expo account
 * first, then the Expo apps of every registered project. Builds are read and started per app,
 * with that app's project, to install and validate an APK before a store release.
 */
export function AppBuildsView({ projects }: { projects: ReturnType<typeof useProjects> }) {
  const [overview, setOverview] = useState<AppBuildsAccountOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [builds, setBuilds] = useState<AppBuild[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [buildsError, setBuildsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);
  // The app the user picked; until then (or once it disappears), the first app of the project
  // open in ATLAS, otherwise the first app.
  const activeKey =
    overview === null
      ? null
      : pickApp(overview.apps, selectedKey, projects.selected?.project.id ?? null);
  const app = overview?.apps.find((item) => appKey(item) === activeKey) ?? null;
  const groups = useMemo(() => groupAppsByProject(overview?.apps ?? []), [overview]);
  // Only the newest request of each kind may change the screen.
  const overviewRequest = useRef(0);
  const buildsRequest = useRef(0);

  const loadOverview = useCallback(async () => {
    const request = ++overviewRequest.current;
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const next = await unwrap(api().appBuilds.accountOverview());
      if (request !== overviewRequest.current) return;
      setOverview(next);
    } catch (caught) {
      if (request === overviewRequest.current) setOverviewError(errorMessage(caught));
    } finally {
      if (request === overviewRequest.current) setOverviewLoading(false);
    }
  }, []);

  const loadBuilds = useCallback(async (target: AccountExpoApp, refresh: boolean) => {
    const request = ++buildsRequest.current;
    setLoading(refresh);
    try {
      const next = await unwrap(
        api().appBuilds.list({ projectId: target.projectId, appDir: target.appDir, refresh }),
      );
      if (request !== buildsRequest.current) return;
      setBuilds(next);
      setBuildsError(null);
    } catch (caught) {
      if (request === buildsRequest.current) setBuildsError(errorMessage(caught));
    } finally {
      if (request === buildsRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void loadOverview(), 0);
    return () => clearTimeout(timer);
  }, [loadOverview]);

  // Stored builds first, then what EAS says now; a previous app's list never stays on screen.
  const cliReady = overview?.cli.available === true;
  useEffect(() => {
    if (app === null) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setBuilds([]);
      setExpanded(null);
      setBuildsError(null);
      void loadBuilds(app, false).then(() =>
        !cancelled && cliReady ? loadBuilds(app, true) : undefined,
      );
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the app changes.
  }, [activeKey, cliReady]);

  useEffect(
    () =>
      onTerminalLifecycle((event) => {
        if (event.type === 'app-builds' && app !== null && event.projectId === app.projectId)
          void loadBuilds(app, false);
      }),
    [app, loadBuilds],
  );

  const replace = (build: AppBuild) =>
    setBuilds((current) => current.map((item) => (item.id === build.id ? build : item)));

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="app-builds-view">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">App Builds</h1>
        <Button
          variant="ghost"
          size="sm"
          disabled={overview === null}
          onClick={() => setTokenOpen(true)}
          aria-label="Expo account"
        >
          <KeyRound />
          <span className="hidden sm:inline">Expo account</span>
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {overviewError && (
            <Alert variant="destructive" role="alert" data-testid="app-builds-overview-error">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words">{overviewError}</span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={overviewLoading}
                  onClick={() => void loadOverview()}
                  data-testid="app-builds-overview-retry"
                >
                  <RefreshCw className={cn(overviewLoading && 'animate-spin')} />
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {notice && (
            <Alert role="status">
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          )}
          {overview === null ? (
            overviewLoading && (
              <p className="text-muted-foreground text-sm" role="status">
                Looking for Expo apps…
              </p>
            )
          ) : (
            <>
              {!overview.cli.available ? (
                <Alert role="status" data-testid="app-builds-cli-missing">
                  <AlertDescription>
                    {overview.cli.reason} · {accountLabel(overview)}
                  </AlertDescription>
                </Alert>
              ) : (
                <p className="text-muted-foreground text-xs" data-testid="app-builds-cli">
                  eas {overview.cli.version ?? ''} from the{' '}
                  {overview.cli.location === 'project'
                    ? `project ${overview.apps[0]?.projectName ?? ''}`.trim()
                    : 'system PATH'}{' '}
                  · {accountLabel(overview)}
                  {overview.hasToken && ' · using the saved access token'}
                </p>
              )}
              {overview.skippedProjects.length > 0 && (
                <p className="text-muted-foreground text-xs" data-testid="app-builds-skipped">
                  Not searched: {skippedProjectsLabel(overview.skippedProjects)}.
                </p>
              )}
              {overview.truncated && (
                <p className="text-muted-foreground text-xs" data-testid="app-builds-truncated">
                  Showing the first {ACCOUNT_APPS_MAX} apps found.
                </p>
              )}
              {overview.apps.length === 0 ? (
                <div className="text-muted-foreground flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm">
                  <Smartphone className="size-6" aria-hidden="true" />
                  <p>
                    {projects.items?.length === 0
                      ? 'Register a project first.'
                      : 'No Expo app with an eas.json was found in your projects (up to three folders deep).'}
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    {overview.apps.length > 1 ? (
                      <Select value={activeKey ?? undefined} onValueChange={setSelectedKey}>
                        <SelectTrigger
                          className="h-8 w-full min-w-0 sm:w-72"
                          aria-label="App"
                          data-testid="app-builds-app"
                        >
                          <SelectValue placeholder="Choose an app" />
                        </SelectTrigger>
                        <SelectContent>
                          {groups.map((group) => (
                            <SelectGroup key={group.projectId}>
                              <SelectLabel>{group.projectName}</SelectLabel>
                              {group.apps.map((item) => (
                                <SelectItem key={appKey(item)} value={appKey(item)}>
                                  {item.name} {item.appDir && `(${item.appDir})`}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : null}
                    <span
                      className="min-w-0 flex-1 truncate text-sm"
                      title={app ? `${app.name} · ${app.projectName}` : undefined}
                      data-testid="app-builds-app-project"
                    >
                      {overview.apps.length === 1 && app && (
                        <span className="font-medium">{app.name} · </span>
                      )}
                      <span className="text-muted-foreground">{app?.projectName}</span>
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!overview.cli.available || loading || app === null}
                      onClick={() => app && void loadBuilds(app, true)}
                      data-testid="app-builds-refresh"
                    >
                      <RefreshCw className={cn(loading && 'animate-spin')} />
                      Refresh
                    </Button>
                    <Button
                      size="sm"
                      disabled={
                        !overview.cli.available || app === null || app.profiles.length === 0
                      }
                      onClick={() => setCreating(true)}
                      data-testid="app-builds-new"
                    >
                      <Plus />
                      New build
                    </Button>
                  </div>
                  {buildsError && (
                    <Alert variant="destructive" role="alert" data-testid="app-builds-error">
                      <AlertDescription>{buildsError}</AlertDescription>
                    </Alert>
                  )}
                  {builds.length === 0 ? (
                    <p className="text-muted-foreground text-sm">
                      {loading ? 'Reading builds from EAS…' : 'No builds yet.'}
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-2" aria-label="Builds">
                      {builds.map((build) => (
                        <BuildCard
                          key={build.id}
                          build={build}
                          appName={app?.name ?? 'app'}
                          expanded={expanded === build.id}
                          onToggle={() =>
                            setExpanded((current) => (current === build.id ? null : build.id))
                          }
                          onChanged={replace}
                        />
                      ))}
                    </ul>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
      {creating && app !== null && (
        <NewBuildDialog
          projectId={app.projectId}
          appDir={app.appDir}
          appName={app.name}
          profiles={app.profiles}
          onClose={() => setCreating(false)}
          onStarted={() => {
            setCreating(false);
            setNotice(
              'The build is being sent to EAS. It appears here once queued, and ATLAS tells you when it is ready.',
            );
          }}
        />
      )}
      {tokenOpen && overview !== null && (
        <TokenDialog
          hasToken={overview.hasToken}
          onClose={() => setTokenOpen(false)}
          onChanged={() => void loadOverview()}
        />
      )}
    </main>
  );
}

function NewBuildDialog({
  projectId,
  appDir,
  appName,
  profiles,
  onClose,
  onStarted,
}: {
  projectId: string;
  appDir: string;
  appName: string;
  profiles: string[];
  onClose: () => void;
  onStarted: () => void;
}) {
  const [platform, setPlatform] = useState<'android' | 'ios'>('android');
  const [profile, setProfile] = useState(profiles.includes('preview') ? 'preview' : profiles[0]!);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await unwrap(api().appBuilds.start({ projectId, appDir, platform, profile, confirm: true }));
      onStarted();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent data-testid="app-build-new-dialog">
        <DialogHeader>
          <DialogTitle>New build of {appName}</DialogTitle>
          <DialogDescription>
            ATLAS runs “eas build --no-wait” in the app folder. The build uses your EAS queue and
            build credits.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="app-build-platform">Platform</Label>
            <Select
              value={platform}
              onValueChange={(value) => setPlatform(value as 'android' | 'ios')}
            >
              <SelectTrigger id="app-build-platform" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="android">Android</SelectItem>
                <SelectItem value="ios">iOS</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="app-build-profile">Profile (eas.json)</Label>
            <Select value={profile} onValueChange={setProfile}>
              <SelectTrigger id="app-build-profile" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {profiles.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {error && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => void start()} data-testid="app-build-start">
            Start build on EAS
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TokenDialog({
  hasToken,
  onClose,
  onChanged,
}: {
  hasToken: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setToken('');
      onChanged();
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Expo account</DialogTitle>
          <DialogDescription>
            By default eas uses the account of “eas login”. An access token from expo.dev (Account
            settings → Access tokens) is stored encrypted on this computer and only given to eas.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <Label htmlFor="expo-token">Access token</Label>
          <Input
            id="expo-token"
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={
              hasToken ? 'A token is saved; paste a new one to replace it' : 'Paste the token'
            }
          />
        </div>
        {error && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          {hasToken && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void run(() => unwrap(api().appBuilds.removeToken()))}
            >
              Remove token
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={busy || token.trim() === ''}
            onClick={() => void run(() => unwrap(api().appBuilds.setToken(token.trim())))}
          >
            Save token
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
