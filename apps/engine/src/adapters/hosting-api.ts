import {
  HOSTING_PULL_REQUESTS_PER_REPOSITORY,
  isHostingWebUrl,
  type HostingProvider,
} from '@atlas/contracts';
import {
  HostingApiError,
  type HostingApi,
  type HostingApiPerson,
  type HostingApiPullRequest,
  type HostingApiPullRequestPage,
  type HostingCredential,
} from '@atlas/hosting';
import type { Logger } from '@atlas/shared';
import { z } from 'zod';

export const GITHUB_API_URL = 'https://api.github.com';
export const BITBUCKET_API_URL = 'https://api.bitbucket.org/2.0';

const REQUEST_TIMEOUT_MS = 15_000;
const RESPONSE_MAX_BYTES = 1024 * 1024;
/** A page of 50 GitHub pull requests carries both repositories in full: about 1 MB. */
const PULL_REQUEST_PAGE_MAX_BYTES = 5 * 1024 * 1024;
const TITLE_MAX = 300;
const BRANCH_MAX = 255;
const MAX_REDIRECTS = 3;

const GitHubUserSchema = z.object({
  id: z.number().int().nullish(),
  login: z.string().min(1).max(255),
  name: z.string().max(255).nullish(),
});
const BitbucketUserSchema = z.object({
  uuid: z.string().max(255).nullish(),
  account_id: z.string().max(255).nullish(),
  username: z.string().max(255).nullish(),
  nickname: z.string().max(255).nullish(),
  display_name: z.string().max(255).nullish(),
});

// Pull request lists (SDD-024 Task 04 Milestone B). Unknown fields are dropped; strings are
// bounded here and cleaned before they leave the adapter.
const GitHubPersonSchema = z.object({
  id: z.number().int().nullish(),
  login: z.string().max(255).nullish(),
});
const GitHubPullRequestSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().max(4096),
  html_url: z.string().max(2048).nullish(),
  draft: z.boolean().nullish(),
  user: GitHubPersonSchema.nullish(),
  head: z.object({ ref: z.string().max(1024) }),
  base: z.object({ ref: z.string().max(1024) }),
  created_at: z.string().max(64),
  updated_at: z.string().max(64),
  requested_reviewers: z.array(GitHubPersonSchema).max(500).nullish(),
  requested_teams: z
    .array(z.object({ name: z.string().max(255).nullish(), slug: z.string().max(255).nullish() }))
    .max(500)
    .nullish(),
});
const GitHubPullRequestListSchema = z.array(GitHubPullRequestSchema).max(100);

const BitbucketPersonSchema = z.object({
  uuid: z.string().max(255).nullish(),
  account_id: z.string().max(255).nullish(),
  nickname: z.string().max(255).nullish(),
  display_name: z.string().max(255).nullish(),
});
const BitbucketBranchSchema = z
  .object({ branch: z.object({ name: z.string().max(1024) }).nullish() })
  .nullish();
const BitbucketPullRequestSchema = z.object({
  id: z.number().int().positive(),
  title: z.string().max(4096),
  draft: z.boolean().nullish(),
  author: BitbucketPersonSchema.nullish(),
  source: BitbucketBranchSchema,
  destination: BitbucketBranchSchema,
  created_on: z.string().max(64),
  updated_on: z.string().max(64),
  links: z.object({ html: z.object({ href: z.string().max(2048) }).nullish() }).nullish(),
  reviewers: z.array(BitbucketPersonSchema).max(500).nullish(),
  participants: z
    .array(
      z.object({
        user: BitbucketPersonSchema.nullish(),
        approved: z.boolean().nullish(),
        state: z.string().max(64).nullish(),
      }),
    )
    .max(1000)
    .nullish(),
});
const BitbucketPullRequestPageSchema = z.object({
  values: z.array(BitbucketPullRequestSchema).max(100),
  next: z.string().max(4096).nullish(),
});

/** Control and bidirectional formatting characters could disguise what a title says. */
const UNSAFE_TEXT = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

function cleanText(value: string | null | undefined, max: number): string {
  const cleaned = (value ?? '').replace(UNSAFE_TEXT, ' ').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function cleanOptional(value: string | null | undefined, max: number): string | null {
  const cleaned = cleanText(value, max);
  return cleaned === '' ? null : cleaned;
}

/** ISO 8601 as given when it parses, so ordering by string stays correct. */
function cleanDate(value: string): string {
  const time = Date.parse(value);
  return Number.isNaN(time) ? new Date(0).toISOString() : new Date(time).toISOString();
}

function githubPerson(person: z.infer<typeof GitHubPersonSchema> | null | undefined) {
  return {
    id: person?.id == null ? null : String(person.id),
    login: cleanOptional(person?.login, 255),
    displayName: null,
  } satisfies HostingApiPerson;
}

function bitbucketPerson(person: z.infer<typeof BitbucketPersonSchema> | null | undefined) {
  return {
    id: person?.uuid ?? person?.account_id ?? null,
    login: cleanOptional(person?.nickname, 255),
    displayName: cleanOptional(person?.display_name, 255),
  } satisfies HostingApiPerson;
}

/** Only a link to the provider's own web page is kept (PLAN-062 R4). */
function webUrl(value: string | null | undefined): string | null {
  return value != null && isHostingWebUrl(value) ? value : null;
}

const MESSAGES = {
  GITHUB: {
    invalid: 'GitHub rejected the token. Create a new token and save it again.',
    denied: 'The token cannot read your GitHub user. Check its permissions.',
  },
  BITBUCKET: {
    invalid:
      'Bitbucket rejected the email and token. Use an API token with scopes and the email of your Atlassian account; app passwords no longer work.',
    denied: 'The token lacks a scope. It needs read:user, read:repository and read:pullrequest.',
  },
} as const;

interface Response {
  status: number;
  headers: Headers;
  body: unknown;
}

/**
 * Read-only GitHub and Bitbucket Cloud REST calls (SDD-024 Task 04, FR-003, FR-022), and
 * the open pull request lists of Milestone B. Every
 * request has a timeout and a size limit, redirects are followed only on the same origin
 * so the Authorization header never leaves the provider, and answers are validated.
 * Tokens are never logged or put in URLs.
 */
export class HttpHostingApi implements HostingApi {
  private readonly bases: Record<HostingProvider, URL>;

  constructor(
    private readonly options: {
      userAgent: string;
      logger: Logger;
      baseUrls?: Partial<Record<HostingProvider, string>>;
    },
  ) {
    this.bases = {
      GITHUB: new URL(`${options.baseUrls?.GITHUB ?? GITHUB_API_URL}/`),
      BITBUCKET: new URL(`${options.baseUrls?.BITBUCKET ?? BITBUCKET_API_URL}/`),
    };
  }

  async verify(provider: HostingProvider, credential: HostingCredential) {
    const response = await this.get(provider, credential, 'user');
    this.raise(provider, response);
    if (provider === 'GITHUB') {
      const user = GitHubUserSchema.safeParse(response.body);
      if (!user.success) throw this.invalidAnswer();
      return {
        login: user.data.login,
        displayName: user.data.name ?? null,
        userId: user.data.id == null ? null : String(user.data.id),
      };
    }
    const user = BitbucketUserSchema.safeParse(response.body);
    const login = user.success ? (user.data.username ?? user.data.nickname) : null;
    if (!user.success || !login) throw this.invalidAnswer();
    return {
      login,
      displayName: user.data.display_name ?? null,
      userId: user.data.uuid ?? user.data.account_id ?? null,
    };
  }

  async pullRequests(
    provider: HostingProvider,
    credential: HostingCredential,
    owner: string,
    name: string,
  ): Promise<HostingApiPullRequestPage | null> {
    const repository = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    const perPage = HOSTING_PULL_REQUESTS_PER_REPOSITORY;
    const path =
      provider === 'GITHUB'
        ? `repos/${repository}/pulls?state=open&sort=updated&direction=desc&per_page=${perPage}`
        : `repositories/${repository}/pullrequests?state=OPEN&sort=-updated_on&pagelen=${perPage}` +
          `&fields=${encodeURIComponent('+values.reviewers,+values.participants')}`;
    const response = await this.get(provider, credential, path, PULL_REQUEST_PAGE_MAX_BYTES);
    if (response.status === 404) return null;
    if (response.status === 403 && !this.rateLimited(response)) {
      throw new HostingApiError(
        'PERMISSION_DENIED',
        provider === 'GITHUB'
          ? 'The token cannot read pull requests here. It needs Pull requests: read (or repo).'
          : 'The token cannot read pull requests here. It needs the read:pullrequest scope.',
      );
    }
    this.raise(provider, response);
    return provider === 'GITHUB' ? this.githubPage(response) : this.bitbucketPage(response);
  }

  private githubPage(response: Response): HostingApiPullRequestPage {
    const list = GitHubPullRequestListSchema.safeParse(response.body);
    if (!list.success) throw this.invalidAnswer();
    const items = list.data.map((item): HostingApiPullRequest => ({
      number: item.number,
      title: cleanText(item.title, TITLE_MAX),
      url: webUrl(item.html_url),
      author: githubPerson(item.user),
      sourceBranch: cleanText(item.head.ref, BRANCH_MAX),
      targetBranch: cleanText(item.base.ref, BRANCH_MAX),
      draft: item.draft === true,
      createdAt: cleanDate(item.created_at),
      updatedAt: cleanDate(item.updated_at),
      reviewers: (item.requested_reviewers ?? []).map(githubPerson),
      teamReviewers: (item.requested_teams ?? [])
        .map((team) => cleanText(team.name ?? team.slug, 255))
        .filter((team) => team !== ''),
    }));
    // GitHub announces further pages only in the Link header.
    const truncated = /<[^>]*>\s*;\s*rel="next"/.test(response.headers.get('link') ?? '');
    return { items, truncated };
  }

  private bitbucketPage(response: Response): HostingApiPullRequestPage {
    const page = BitbucketPullRequestPageSchema.safeParse(response.body);
    if (!page.success) throw this.invalidAnswer();
    const items = page.data.values.map((item): HostingApiPullRequest => {
      // Bitbucket keeps reviewers who already answered; only pending ones are listed.
      const answered = new Set(
        (item.participants ?? [])
          .filter(
            (participant) =>
              participant.approved === true ||
              participant.state === 'approved' ||
              participant.state === 'changes_requested',
          )
          .map((participant) => bitbucketPerson(participant.user).id)
          .filter((id): id is string => id !== null),
      );
      return {
        number: item.id,
        title: cleanText(item.title, TITLE_MAX),
        url: webUrl(item.links?.html?.href),
        author: bitbucketPerson(item.author),
        sourceBranch: cleanText(item.source?.branch?.name, BRANCH_MAX),
        targetBranch: cleanText(item.destination?.branch?.name, BRANCH_MAX),
        draft: item.draft === true,
        createdAt: cleanDate(item.created_on),
        updatedAt: cleanDate(item.updated_on),
        reviewers: (item.reviewers ?? [])
          .map(bitbucketPerson)
          .filter((reviewer) => reviewer.id === null || !answered.has(reviewer.id)),
        teamReviewers: [],
      };
    });
    return { items, truncated: !!page.data.next };
  }

  async repositoryAccess(
    provider: HostingProvider,
    credential: HostingCredential,
    owner: string,
    name: string,
  ): Promise<'ACCESSIBLE' | 'NOT_FOUND'> {
    const path = `${provider === 'GITHUB' ? 'repos' : 'repositories'}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    const response = await this.get(provider, credential, path);
    // Providers answer 404 (or 403 for a token without that repository) instead of telling
    // whether a private repository exists.
    if (response.status === 404) return 'NOT_FOUND';
    if (response.status === 403 && !this.rateLimited(response)) return 'NOT_FOUND';
    this.raise(provider, response);
    return 'ACCESSIBLE';
  }

  private raise(provider: HostingProvider, response: Response): void {
    const { status } = response;
    if (status >= 200 && status < 300) return;
    if (status === 401)
      throw new HostingApiError('INVALID_CREDENTIALS', MESSAGES[provider].invalid);
    if (this.rateLimited(response)) {
      throw new HostingApiError(
        'RATE_LIMITED',
        'The provider is limiting requests. Try again in a few minutes.',
      );
    }
    if (status === 403) throw new HostingApiError('PERMISSION_DENIED', MESSAGES[provider].denied);
    if (status >= 500) {
      throw new HostingApiError('UNREACHABLE', 'The provider is unavailable. Try again later.');
    }
    throw new HostingApiError('ERROR', `The provider answered with status ${status}.`);
  }

  private rateLimited(response: Response): boolean {
    return (
      response.status === 429 ||
      (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
    );
  }

  private invalidAnswer(): HostingApiError {
    return new HostingApiError('ERROR', 'The provider sent an answer ATLAS did not understand.');
  }

  private headers(provider: HostingProvider, credential: HostingCredential): Headers {
    const headers = new Headers({ 'User-Agent': this.options.userAgent });
    if (provider === 'GITHUB') {
      headers.set('Accept', 'application/vnd.github+json');
      headers.set('X-GitHub-Api-Version', '2022-11-28');
      headers.set('Authorization', `Bearer ${credential.token}`);
    } else {
      headers.set('Accept', 'application/json');
      const basic = Buffer.from(`${credential.email ?? ''}:${credential.token}`).toString('base64');
      headers.set('Authorization', `Basic ${basic}`);
    }
    return headers;
  }

  private async get(
    provider: HostingProvider,
    credential: HostingCredential,
    path: string,
    maxBytes = RESPONSE_MAX_BYTES,
  ): Promise<Response> {
    const base = this.bases[provider];
    let url = new URL(path, base);
    for (let redirects = 0; ; redirects++) {
      let response: globalThis.Response;
      try {
        response = await fetch(url, {
          headers: this.headers(provider, credential),
          redirect: 'manual',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        this.options.logger.info('Hosting provider request failed', {
          provider,
          timedOut,
          reason: error instanceof Error ? error.name : 'unknown',
        });
        throw new HostingApiError(
          'UNREACHABLE',
          timedOut
            ? 'The provider did not answer in time.'
            : 'The provider could not be reached. Check the connection.',
        );
      }
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location !== null) {
        await response.body?.cancel();
        const next = new URL(location, url);
        // A renamed repository redirects within the API; anything else is not followed.
        if (next.origin !== base.origin || redirects >= MAX_REDIRECTS) {
          throw new HostingApiError('ERROR', 'The provider redirected the request elsewhere.');
        }
        url = next;
        continue;
      }
      return {
        status: response.status,
        headers: response.headers,
        body: await this.json(response, maxBytes),
      };
    }
  }

  private async json(response: globalThis.Response, maxBytes: number): Promise<unknown> {
    const reader = response.body?.getReader();
    if (reader === undefined) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new HostingApiError('ERROR', 'The provider sent an answer that is too large.');
      }
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch {
      return null;
    }
  }
}

/**
 * Provider API addresses for the tests: only loopback http(s) URLs are accepted, so a
 * token can never be sent to another host by changing the environment.
 */
export function hostingApiOverrides(
  env: Record<string, string | undefined>,
  logger: Logger,
): Partial<Record<HostingProvider, string>> {
  const result: Partial<Record<HostingProvider, string>> = {};
  const entries: [HostingProvider, string][] = [
    ['GITHUB', 'ATLAS_GITHUB_API_URL'],
    ['BITBUCKET', 'ATLAS_BITBUCKET_API_URL'],
  ];
  for (const [provider, name] of entries) {
    const value = env[name];
    if (!value) continue;
    try {
      const url = new URL(value);
      const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
      if (!loopback || (url.protocol !== 'http:' && url.protocol !== 'https:')) throw new Error();
      result[provider] = value.replace(/\/+$/, '');
      logger.warn(`Hosting API calls use ${name}`);
    } catch {
      logger.warn(`Ignoring ${name}: only loopback addresses are accepted`);
    }
  }
  return result;
}
