import type {
  HostingAccessState,
  HostingAccountState,
  HostingProvider,
  HostingPullRequestScan,
  HostingRemoteKind,
} from '@atlas/contracts';
import type { Logger } from '@atlas/shared';

/** A hosting account as stored: metadata only, never a token (FR-020). */
export interface HostingAccountRecord {
  id: string;
  provider: HostingProvider;
  label: string;
  email: string | null;
  login: string | null;
  displayName: string | null;
  sshAliases: string[];
  state: HostingAccountState;
  stateMessage: string | null;
  checkedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HostingAccountRepository {
  list(): Promise<HostingAccountRecord[]>;
  get(id: string): Promise<HostingAccountRecord | null>;
  insert(record: HostingAccountRecord): Promise<void>;
  update(record: HostingAccountRecord): Promise<void>;
  /** Manual choices pointing at the account are cleared; its access results removed. */
  remove(id: string): Promise<void>;
}

/** A remote of a registered project, as last scanned. */
export interface HostingRemoteRecord {
  projectId: string;
  remoteName: string;
  /** Without credentials. */
  remoteUrl: string;
  kind: HostingRemoteKind;
  provider: HostingProvider | null;
  sshAlias: string | null;
  host: string | null;
  owner: string | null;
  name: string | null;
  repositoryKey: string | null;
  /** The user's choice (FR-002); null for automatic assignment. */
  manualAccountId: string | null;
  removedAt: string | null;
  updatedAt: string;
}

export interface HostingRemoteRepository {
  list(): Promise<HostingRemoteRecord[]>;
  /** Inserts or updates by project and remote name; keeps the manual choice. */
  upsert(record: Omit<HostingRemoteRecord, 'manualAccountId'>): Promise<void>;
  setManualAccount(projectId: string, remoteName: string, accountId: string | null): Promise<void>;
  delete(projectId: string, remoteName: string): Promise<void>;
}

export interface HostingAccessRecord {
  repositoryKey: string;
  accountId: string;
  access: HostingAccessState;
  checkedAt: string;
}

export interface HostingAccessRepository {
  list(): Promise<HostingAccessRecord[]>;
  put(record: HostingAccessRecord): Promise<void>;
}

/** Registered projects, as far as remote discovery needs them. */
export interface HostingProjectSource {
  list(): Promise<
    { id: string; name: string; workspacePath: string; available: boolean; repository: boolean }[]
  >;
}

/** Reads `git remote -v` of a project folder; throws when it is not a repository. */
export interface HostingRemoteReader {
  remotes(
    workspacePath: string,
  ): Promise<{ name: string; fetchUrl: string | null; pushUrl: string | null }[]>;
}

/** The user's SSH client configuration with its Include files inlined; null when absent. */
export interface SshConfigSource {
  read(): Promise<string | null>;
}

/** Tokens held by the Engine host for the running session; set by the main process. */
export interface HostingCredentialSource {
  get(accountId: string): string | null;
}

export interface HostingCredential {
  /** Bitbucket uses the Atlassian account email with the API token; GitHub only the token. */
  email: string | null;
  token: string;
}

/** A provider answer, mapped to what ATLAS can explain (FR-003, FR-011). */
export type HostingApiFailure =
  'INVALID_CREDENTIALS' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'UNREACHABLE' | 'ERROR';

export class HostingApiError extends Error {
  constructor(
    readonly failure: HostingApiFailure,
    /** Short and safe to show; never contains a token or a response body. */
    message: string,
  ) {
    super(message);
    this.name = 'HostingApiError';
  }
}

/** Read-only provider calls; implemented in the Engine with timeouts and size limits. */
export interface HostingApi {
  /**
   * The authenticated user, or a HostingApiError. `userId` is the provider's stable
   * identifier (GitHub `id`, Bitbucket `uuid`), used to recognize the user in pull requests.
   */
  verify(
    provider: HostingProvider,
    credential: HostingCredential,
  ): Promise<{ login: string; displayName: string | null; userId: string | null }>;
  /** Whether the account can read the repository; HostingApiError for other failures. */
  repositoryAccess(
    provider: HostingProvider,
    credential: HostingCredential,
    owner: string,
    name: string,
  ): Promise<'ACCESSIBLE' | 'NOT_FOUND'>;
  /**
   * The first page of open pull requests, most recently updated first (Milestone B); null
   * when the account cannot see the repository, a HostingApiError for other failures.
   */
  pullRequests(
    provider: HostingProvider,
    credential: HostingCredential,
    owner: string,
    name: string,
  ): Promise<HostingApiPullRequestPage | null>;
}

/** A person as a provider names them; `id` is the stable identifier when given. */
export interface HostingApiPerson {
  id: string | null;
  login: string | null;
  displayName: string | null;
}

/** An open pull request as read from a provider, already validated and cleaned. */
export interface HostingApiPullRequest {
  number: number;
  title: string;
  /** Only an https page on the provider's own web host; null otherwise. */
  url: string | null;
  author: HostingApiPerson;
  sourceBranch: string;
  targetBranch: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  /** People whose review is still pending. */
  reviewers: HostingApiPerson[];
  teamReviewers: string[];
}

export interface HostingApiPullRequestPage {
  items: HostingApiPullRequest[];
  /** The provider has more open pull requests than this page. */
  truncated: boolean;
}

export interface HostingServiceDependencies {
  accounts: HostingAccountRepository;
  remotes: HostingRemoteRepository;
  access: HostingAccessRepository;
  projects: HostingProjectSource;
  remoteReader: HostingRemoteReader;
  sshConfig: SshConfigSource;
  credentials: HostingCredentialSource;
  api: HostingApi;
  clock: { now(): Date };
  generateId: () => string;
  logger: Logger;
  /**
   * Called after every pull request refresh, by hand or automatic (Milestones C and D);
   * failures are the listener's to handle.
   */
  onPullRequestsRead?: (scan: HostingPullRequestScan) => Promise<void>;
}

/** Application settings as stored text (the Engine's settings table). */
export interface HostingSettingsStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}
