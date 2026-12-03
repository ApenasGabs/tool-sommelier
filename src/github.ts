import type { FetchFn, RepoData, RepoRef } from './types.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 15_000;

export class GitHubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'GitHubError';
  }
}

interface RawRepo {
  full_name: string;
  html_url: string;
  description: string | null;
  homepage: string | null;
  language: string | null;
  topics?: string[];
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  license: { spdx_id: string | null; name: string } | null;
  archived: boolean;
  fork: boolean;
  created_at: string;
  pushed_at: string;
}

interface RawSearch {
  items: { full_name: string; name: string; stargazers_count: number }[];
}

export interface SearchHit {
  owner: string;
  name: string;
  stars: number;
}

export const githubHeaders = (token: string, accept = 'application/vnd.github+json'): Record<string, string> => {
  const headers: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'tool-sommelier',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token.trim()) headers.Authorization = `Bearer ${token.trim()}`;
  return headers;
};

export const GITHUB_API = API;

export const createGitHubClient = (fetchFn: FetchFn = fetch, token = process.env.GITHUB_TOKEN ?? '') => {
  const headers = githubHeaders(token);

  const request = async (path: string): Promise<Response> =>
    fetchFn(`${API}${path}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });

  const getJson = async <T>(path: string): Promise<T> => {
    const res = await request(path);
    if (!res.ok) {
      const hint = res.status === 403 || res.status === 429 ? ' (rate limit? set GITHUB_TOKEN)' : '';
      throw new GitHubError(`GitHub ${res.status} on ${path}${hint}`, res.status);
    }
    return (await res.json()) as T;
  };

  const getLatestReleaseAt = async ({ owner, name }: RepoRef): Promise<string | null> => {
    const res = await request(`/repos/${owner}/${name}/releases/latest`);
    if (!res.ok) return null;
    const body = (await res.json()) as { published_at?: string | null };
    return body.published_at ?? null;
  };

  /** Counts contributors with a single request by reading the last page of a per_page=1 listing. */
  const getContributorCount = async ({ owner, name }: RepoRef): Promise<number | null> => {
    const res = await request(`/repos/${owner}/${name}/contributors?per_page=1&anon=1`);
    if (!res.ok) return null;
    const link = res.headers.get('link') ?? '';
    const last = /[?&]page=(\d+)>;\s*rel="last"/.exec(link);
    if (last?.[1]) return Number(last[1]);
    const body = (await res.json()) as unknown[];
    return Array.isArray(body) ? body.length : null;
  };

  const getRepo = async (ref: RepoRef): Promise<RepoData> => {
    const raw = await getJson<RawRepo>(`/repos/${ref.owner}/${ref.name}`);
    const [owner = ref.owner, name = ref.name] = raw.full_name.split('/');
    const canonical = { owner, name };
    const [latestReleaseAt, contributors] = await Promise.all([
      getLatestReleaseAt(canonical).catch(() => null),
      getContributorCount(canonical).catch(() => null),
    ]);
    return {
      fullName: raw.full_name,
      url: raw.html_url,
      description: raw.description,
      homepage: raw.homepage || null,
      language: raw.language,
      topics: raw.topics ?? [],
      stars: raw.stargazers_count,
      forks: raw.forks_count,
      openIssues: raw.open_issues_count,
      license: raw.license?.spdx_id && raw.license.spdx_id !== 'NOASSERTION' ? raw.license.spdx_id : raw.license?.name ?? null,
      archived: raw.archived,
      isFork: raw.fork,
      createdAt: raw.created_at,
      pushedAt: raw.pushed_at,
      latestReleaseAt,
      contributors,
    };
  };

  const getReadme = async ({ owner, name }: RepoRef): Promise<string | null> => {
    const res = await fetchFn(`${API}/repos/${owner}/${name}/readme`, {
      headers: githubHeaders(token, 'application/vnd.github.raw+json'),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.slice(0, 200_000);
  };

  const searchRepos = async (term: string, limit = 5): Promise<SearchHit[]> => {
    const q = encodeURIComponent(`${term} in:name,description stars:>50`);
    const body = await getJson<RawSearch>(`/search/repositories?q=${q}&sort=stars&order=desc&per_page=${limit}`);
    return body.items.map((item) => {
      const [owner = '', name = item.name] = item.full_name.split('/');
      return { owner, name, stars: item.stargazers_count };
    });
  };

  return { getRepo, getReadme, searchRepos };
};

export type GitHubClient = ReturnType<typeof createGitHubClient>;
