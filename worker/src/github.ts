import {
  AVATAR_SIZE,
  decodeImage,
  fallbackIdenticon,
  sampleAvatar,
  type AvatarPixels,
} from "./avatar.ts";

export const GITHUB_DEFAULT_USER = "jtpotato";
export const GITHUB_API_DEFAULT_BASE = "https://api.github.com";

const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 250;
const MAX_REPO_PAGES = 3;
const AVATAR_REQUEST_SIZE = 64;

export interface GitHubProfile {
  login: string;
  name?: string;
  avatarUrl?: string;
  bio?: string;
  company?: string;
  location?: string;
  blog?: string;
  twitterUsername?: string;
  publicRepos: number;
  publicGists: number;
  followers: number;
  following: number;
  createdAt?: string;
}

export interface GitHubRepoStats {
  stars: number;
  forks: number;
  topRepo?: { name: string; stars: number };
  topLanguage?: string;
}

export interface GitHubActivity {
  contributions?: number;
  commits?: number;
  linesAdded?: number;
  linesRemoved?: number;
}

export interface GitHubSnapshot {
  profile: GitHubProfile;
  repos?: GitHubRepoStats;
  activity?: GitHubActivity;
  avatar: AvatarPixels;
}

export interface FetchGitHubOptions {
  user?: string;
  token?: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
}

export class GitHubApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function githubHeaders(token: string | undefined, accept: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    "User-Agent": "jtpotato-readme-worker",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchGitHubJson(
  url: string,
  token: string | undefined,
  fetchImpl: typeof fetch,
  retryDelayMs: number,
): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: githubHeaders(token, "application/vnd.github+json"),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastError = error;
      if (attempt === 0) {
        await sleep(retryDelayMs);
        continue;
      }
      throw error;
    }

    if (response.ok) {
      return (await response.json()) as unknown;
    }

    const retryable = response.status === 429 || response.status === 503 || response.status >= 500;
    lastError = new GitHubApiError(`GitHub API returned ${response.status}`, response.status);
    if (!retryable || attempt > 0) throw lastError;
    await sleep(retryDelayMs);
  }
  throw lastError;
}

const ACTIVITY_QUERY = `query($login: String!, $prQuery: String!, $cursor: String) {
  user(login: $login) {
    contributionsCollection {
      contributionCalendar { totalContributions }
    }
  }
  search(query: $prQuery, type: ISSUE, first: 100, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest { additions deletions }
    }
  }
}`;

async function fetchCommitCount(
  apiBase: string,
  user: string,
  token: string | undefined,
  fetchImpl: typeof fetch,
  retryDelayMs: number,
): Promise<number | undefined> {
  const url = `${apiBase}/search/commits?q=${encodeURIComponent(`author:${user}`)}&per_page=1`;
  const payload = await fetchGitHubJson(url, token, fetchImpl, retryDelayMs);
  const count = (payload && typeof payload === "object" ? payload : {}) as { total_count?: unknown };
  return typeof count.total_count === "number" && Number.isFinite(count.total_count) ? count.total_count : undefined;
}

async function fetchGraphQLActivity(
  apiBase: string,
  user: string,
  token: string | undefined,
  fetchImpl: typeof fetch,
): Promise<{ contributions?: number; linesAdded?: number; linesRemoved?: number } | undefined> {
  if (!token) return undefined;
  let cursor: string | null = null;
  let contributions: number | undefined;
  let linesAdded = 0;
  let linesRemoved = 0;
  let sawSearch = false;

  for (let page = 0; page < MAX_REPO_PAGES; page++) {
    const response = await fetchImpl(`${apiBase}/graphql`, {
      method: "POST",
      headers: { ...githubHeaders(token, "application/json"), "Content-Type": "application/json" },
      body: JSON.stringify({
        query: ACTIVITY_QUERY,
        variables: { login: user, prQuery: `author:${user} type:pr is:merged`, cursor },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new GitHubApiError(`GitHub API returned ${response.status}`, response.status);
    }
    const payload = (await response.json()) as {
      data?: { user?: unknown; search?: unknown };
      errors?: unknown;
    };
    if (payload.errors) throw new Error("GitHub GraphQL returned errors");

    const dataUser = payload.data?.user;
    if (dataUser && typeof dataUser === "object") {
      const userData = dataUser as {
        contributionsCollection?: { contributionCalendar?: { totalContributions?: unknown } };
      };
      if (contributions === undefined) {
        contributions = asNumber(userData.contributionsCollection?.contributionCalendar?.totalContributions);
      }
    }

    const dataSearch = payload.data?.search;
    if (!dataSearch || typeof dataSearch !== "object") break;
    const searchData = dataSearch as {
      pageInfo?: { hasNextPage?: unknown; endCursor?: unknown };
      nodes?: unknown;
    };
    sawSearch = true;
    const nodes = Array.isArray(searchData.nodes) ? searchData.nodes : [];
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      const pull = node as { additions?: unknown; deletions?: unknown };
      linesAdded += asNumber(pull.additions);
      linesRemoved += asNumber(pull.deletions);
    }
    const pageInfo = searchData.pageInfo;
    if (!pageInfo?.hasNextPage || typeof pageInfo.endCursor !== "string") break;
    cursor = pageInfo.endCursor;
  }

  return {
    contributions,
    linesAdded: sawSearch ? linesAdded : undefined,
    linesRemoved: sawSearch ? linesRemoved : undefined,
  };
}

function parseProfile(raw: unknown, fallbackLogin: string): GitHubProfile {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    login: asString(data.login) ?? fallbackLogin,
    name: asString(data.name),
    avatarUrl: asString(data.avatar_url),
    bio: asString(data.bio),
    company: asString(data.company),
    location: asString(data.location),
    blog: asString(data.blog),
    twitterUsername: asString(data.twitter_username),
    publicRepos: asNumber(data.public_repos),
    publicGists: asNumber(data.public_gists),
    followers: asNumber(data.followers),
    following: asNumber(data.following),
    createdAt: asString(data.created_at),
  };
}

async function fetchOwnedRepos(
  apiBase: string,
  user: string,
  token: string | undefined,
  fetchImpl: typeof fetch,
  retryDelayMs: number,
): Promise<unknown[]> {
  const repos: unknown[] = [];
  for (let page = 1; page <= MAX_REPO_PAGES; page++) {
    const url = `${apiBase}/users/${encodeURIComponent(user)}/repos?per_page=100&type=owner&sort=updated&page=${page}`;
    const payload = await fetchGitHubJson(url, token, fetchImpl, retryDelayMs);
    if (!Array.isArray(payload)) break;
    repos.push(...payload);
    if (payload.length < 100) break;
  }
  return repos;
}

function summarizeRepos(repos: readonly unknown[]): GitHubRepoStats {
  let stars = 0;
  let forks = 0;
  let topRepo: GitHubRepoStats["topRepo"];
  const languages = new Map<string, number>();

  for (const raw of repos) {
    if (!raw || typeof raw !== "object") continue;
    const repo = raw as Record<string, unknown>;
    const repoStars = asNumber(repo.stargazers_count);
    stars += repoStars;
    forks += asNumber(repo.forks_count);
    const name = asString(repo.name);
    if (name && repoStars > 0 && (!topRepo || repoStars > topRepo.stars)) {
      topRepo = { name, stars: repoStars };
    }
    const language = asString(repo.language);
    if (language) languages.set(language, (languages.get(language) ?? 0) + 1);
  }

  let topLanguage: string | undefined;
  let topLanguageCount = 0;
  for (const [language, count] of languages) {
    if (count > topLanguageCount) {
      topLanguage = language;
      topLanguageCount = count;
    }
  }

  return { stars, forks, topRepo, topLanguage };
}

async function loadAvatar(
  avatarUrl: string | undefined,
  token: string | undefined,
  fetchImpl: typeof fetch,
): Promise<AvatarPixels | undefined> {
  if (!avatarUrl) return undefined;
  try {
    const url = new URL(avatarUrl);
    url.searchParams.set("s", String(AVATAR_REQUEST_SIZE));
    const response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: githubHeaders(token, "image/*"),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const image = await decodeImage(bytes);
    return image ? sampleAvatar(image, AVATAR_SIZE) : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchGitHubSnapshot(options: FetchGitHubOptions = {}): Promise<GitHubSnapshot> {
  const {
    token,
    apiBase = GITHUB_API_DEFAULT_BASE,
    fetchImpl = fetch,
    retryDelayMs = RETRY_DELAY_MS,
  } = options;
  const user = options.user?.trim() || GITHUB_DEFAULT_USER;
  const base = apiBase.replace(/\/+$/, "");

  const [profileRaw, reposRaw, commits, activityRaw] = await Promise.all([
    fetchGitHubJson(`${base}/users/${encodeURIComponent(user)}`, token, fetchImpl, retryDelayMs),
    fetchOwnedRepos(base, user, token, fetchImpl, retryDelayMs).catch(() => null),
    fetchCommitCount(base, user, token, fetchImpl, retryDelayMs).catch(() => undefined),
    fetchGraphQLActivity(base, user, token, fetchImpl).catch(() => undefined),
  ]);

  const profile = parseProfile(profileRaw, user);
  const repos = reposRaw ? summarizeRepos(reposRaw) : undefined;
  const activity: GitHubActivity = {};
  if (commits !== undefined) activity.commits = commits;
  if (activityRaw?.contributions !== undefined) activity.contributions = activityRaw.contributions;
  if (activityRaw?.linesAdded !== undefined) activity.linesAdded = activityRaw.linesAdded;
  if (activityRaw?.linesRemoved !== undefined) activity.linesRemoved = activityRaw.linesRemoved;
  const avatar = (await loadAvatar(profile.avatarUrl, token, fetchImpl)) ?? fallbackIdenticon(profile.login);

  return {
    profile,
    repos,
    activity: Object.keys(activity).length > 0 ? activity : undefined,
    avatar,
  };
}
