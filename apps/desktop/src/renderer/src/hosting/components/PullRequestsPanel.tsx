import type {
  HostingAccount,
  HostingPullRequest,
  HostingPullRequestRepository,
} from '@atlas/contracts';
import { ExternalLink, GitPullRequest, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { relativeTime } from '@/components/git/git-format';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  PROVIDER_LABELS,
  PULL_REQUEST_GROUPS,
  PULL_REQUEST_REPOSITORY_STATE_LABELS,
  filterPullRequests,
  pullRequestProjects,
} from '../format';
import { useLastPullRequests } from '../hooks/useLastPullRequests';
import { AutoRefreshControl } from './AutoRefreshControl';

const ALL_PROJECTS = '__all__';

export type PullRequestsTab = 'pull-requests' | 'repositories' | 'accounts';

/** Where the user fixes what kept a repository out of the list. */
function fixTab(repository: HostingPullRequestRepository): PullRequestsTab {
  return repository.state === 'NO_ACCOUNT' ||
    repository.state === 'NO_CREDENTIAL' ||
    repository.state === 'INVALID_CREDENTIALS' ||
    repository.state === 'PERMISSION_DENIED'
    ? 'accounts'
    : 'repositories';
}

function personName(person: HostingPullRequest['author']): string {
  return person.displayName ?? person.login ?? 'Unknown';
}

function PullRequestItem({
  pullRequest,
  onError,
}: {
  pullRequest: HostingPullRequest;
  onError: (message: string) => void;
}) {
  const pending = [
    ...pullRequest.reviewers.map(personName),
    ...pullRequest.teamReviewers.map((team) => `${team} (team)`),
  ];
  const label = `${pullRequest.owner}/${pullRequest.name}#${pullRequest.number}`;
  return (
    <li
      className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-start"
      data-testid="pull-request"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 text-sm font-medium break-words">{pullRequest.title}</span>
          {pullRequest.draft && <Badge variant="outline">Draft</Badge>}
        </div>
        <p className="text-muted-foreground flex flex-wrap gap-x-2 text-xs">
          <span className="font-mono">{label}</span>
          <span>{PROVIDER_LABELS[pullRequest.provider]}</span>
          <span>by {personName(pullRequest.author)}</span>
          <span title={pullRequest.updatedAt}>updated {relativeTime(pullRequest.updatedAt)}</span>
        </p>
        <p
          className="text-muted-foreground truncate font-mono text-xs"
          title={`${pullRequest.sourceBranch} → ${pullRequest.targetBranch}`}
        >
          {pullRequest.sourceBranch} → {pullRequest.targetBranch}
        </p>
        <p className="text-muted-foreground text-xs">
          {pullRequest.projects.map((project) => project.projectName).join(', ')}
          {pending.length > 0 && ` · Review pending: ${pending.join(', ')}`}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        disabled={pullRequest.url === null}
        title={pullRequest.url ?? 'The provider did not send a page for this pull request'}
        aria-label={`Open ${label} in the browser`}
        onClick={() => {
          if (pullRequest.url === null) return;
          void unwrap(api().hosting.openPullRequest(pullRequest.url)).catch((caught: unknown) =>
            onError(errorMessage(caught)),
          );
        }}
        data-testid="pull-request-open"
      >
        <ExternalLink />
        Open
      </Button>
    </li>
  );
}

/**
 * Open pull requests of the registered projects' repositories (SDD-024 Task 04 Milestone
 * B). The providers are asked when the user refreshes (PLAN-062 Q4), or on a schedule the
 * user turned on (Milestone C); the last result comes from Engine memory.
 */
export function PullRequestsPanel({
  accounts,
  onAccountsChanged,
  onOpenTab,
}: {
  accounts: HostingAccount[];
  onAccountsChanged: () => void;
  onOpenTab: (tab: PullRequestsTab) => void;
}) {
  // Reloaded after every refresh, including automatic ones (Milestone C).
  const { scan, loading: loadingLast, error: loadError, setScan } = useLastPullRequests();
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? loadError;
  const [projectId, setProjectId] = useState<string | null>(null);
  const [text, setText] = useState('');

  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      setScan(await unwrap(api().hosting.pullRequests({})));
      // A refresh verifies each account; their states may have changed.
      onAccountsChanged();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRefreshing(false);
    }
  };

  const projects = useMemo(() => pullRequestProjects(scan), [scan]);
  // A project that disappeared from the last refresh no longer filters anything.
  const selectedProject =
    projectId !== null && projects.some((project) => project.projectId === projectId)
      ? projectId
      : null;
  const visible = useMemo(
    () => filterPullRequests(scan?.pullRequests ?? [], { projectId: selectedProject, text }),
    [scan, selectedProject, text],
  );
  const problems = (scan?.repositories ?? []).filter((repository) => repository.state !== 'LOADED');
  const truncated = (scan?.repositories ?? []).filter((repository) => repository.truncated);
  const canRefresh = accounts.some((account) => account.hasCredential);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="hosting-pull-requests-title">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="hosting-pull-requests-title" className="min-w-0 flex-1 text-sm font-semibold">
          Open pull requests
        </h2>
        {scan !== null && (
          <span className="text-muted-foreground text-xs" title={scan.fetchedAt}>
            Updated {relativeTime(scan.fetchedAt)}
          </span>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={refreshing || !canRefresh}
          onClick={() => void refresh()}
          title={
            canRefresh
              ? 'Ask GitHub and Bitbucket for the open pull requests'
              : 'Add an account with a token first'
          }
          data-testid="pull-requests-refresh"
        >
          <RefreshCw className={cn(refreshing && 'animate-spin')} />
          {refreshing ? 'Refreshing…' : 'Refresh pull requests'}
        </Button>
      </div>

      {canRefresh && <AutoRefreshControl />}

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {!canRefresh && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center">
          <GitPullRequest className="text-muted-foreground size-6" aria-hidden="true" />
          <p className="text-sm font-medium">Connect an account</p>
          <p className="text-muted-foreground max-w-md text-xs">
            Add a GitHub or Bitbucket Cloud account with a token to read the open pull requests of
            your projects.
          </p>
          <Button variant="outline" size="sm" onClick={() => onOpenTab('accounts')}>
            Go to Accounts
          </Button>
        </div>
      )}

      {canRefresh && scan === null && !loadingLast && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center">
          <GitPullRequest className="text-muted-foreground size-6" aria-hidden="true" />
          <p className="text-sm font-medium">Not read yet</p>
          <p className="text-muted-foreground max-w-md text-xs">
            ATLAS asks the providers only when you choose Refresh pull requests.
          </p>
        </div>
      )}

      {scan !== null && scan.repositories.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center">
          <p className="text-sm font-medium">No GitHub or Bitbucket repositories</p>
          <p className="text-muted-foreground max-w-md text-xs">
            Registered projects with a GitHub or Bitbucket Cloud remote are read here.
          </p>
          <Button variant="outline" size="sm" onClick={() => onOpenTab('repositories')}>
            Go to Repositories
          </Button>
        </div>
      )}

      {scan !== null && scan.repositories.length > 0 && (
        <>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Select
              value={selectedProject ?? ALL_PROJECTS}
              onValueChange={(value) => setProjectId(value === ALL_PROJECTS ? null : value)}
            >
              <SelectTrigger
                className="h-8 w-full sm:w-56"
                aria-label="Filter by project"
                data-testid="pull-requests-project"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
                {projects.map((project) => (
                  <SelectItem key={project.projectId} value={project.projectId}>
                    {project.projectName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              className="h-8"
              type="search"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Filter by title, number, branch or author"
              aria-label="Filter pull requests"
              maxLength={200}
              data-testid="pull-requests-filter"
            />
          </div>

          {problems.length > 0 && (
            <Alert role="status" data-testid="pull-requests-problems">
              <AlertDescription>
                <p className="font-medium">
                  {problems.length === 1
                    ? '1 repository could not be read'
                    : `${problems.length} repositories could not be read`}
                </p>
                <ul className="mt-1 flex flex-col gap-1">
                  {problems.map((repository) => (
                    <li
                      key={repository.repositoryKey}
                      className="flex flex-wrap items-center gap-x-2 text-xs"
                    >
                      <span className="font-mono">
                        {repository.owner}/{repository.name}
                      </span>
                      <Badge variant="outline">
                        {PULL_REQUEST_REPOSITORY_STATE_LABELS[repository.state]}
                      </Badge>
                      <span className="text-muted-foreground">{repository.message}</span>
                      <Button
                        variant="link"
                        size="xs"
                        className="h-auto p-0"
                        onClick={() => onOpenTab(fixTab(repository))}
                      >
                        {fixTab(repository) === 'accounts'
                          ? 'Go to Accounts'
                          : 'Go to Repositories'}
                      </Button>
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
          {(scan.repositoriesNotChecked > 0 || truncated.length > 0) && (
            <p className="text-muted-foreground text-xs" data-testid="pull-requests-limits">
              {scan.repositoriesNotChecked > 0 &&
                `${scan.repositoriesNotChecked} more repositories were not asked: at most 50 per refresh. `}
              {truncated.length > 0 &&
                `Only the 50 most recently updated are shown for ${truncated
                  .map((repository) => `${repository.owner}/${repository.name}`)
                  .join(', ')}.`}
            </p>
          )}

          {PULL_REQUEST_GROUPS.map((group) => {
            const items = visible.filter((pullRequest) => pullRequest.relation === group.relation);
            const id = `pull-requests-${group.relation.toLowerCase()}`;
            return (
              <section
                key={group.relation}
                className="flex flex-col gap-2"
                aria-labelledby={id}
                data-testid={`pull-requests-group-${group.relation}`}
              >
                <h3 id={id} className="text-sm font-medium">
                  {group.title}{' '}
                  <span className="text-muted-foreground font-normal">({items.length})</span>
                </h3>
                {items.length === 0 ? (
                  <p className="text-muted-foreground text-xs">Nothing here.</p>
                ) : (
                  <ul className="flex flex-col gap-2" aria-label={group.title}>
                    {items.map((pullRequest) => (
                      <PullRequestItem
                        key={`${pullRequest.repositoryKey}#${pullRequest.number}`}
                        pullRequest={pullRequest}
                        onError={setError}
                      />
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
