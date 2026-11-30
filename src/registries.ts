import { detectLinks } from './detect.js';
import type { FetchFn, RepoRef } from './types.js';

const TIMEOUT_MS = 10_000;

const firstGithubRef = (values: (string | undefined | null)[]): RepoRef | null => {
  for (const value of values) {
    if (!value) continue;
    const link = detectLinks(value).find((l) => l.kind === 'github');
    if (link) {
      const [owner = '', name = ''] = link.id.split('/');
      return { owner, name };
    }
  }
  return null;
};

export const npmToRepo = async (pkg: string, fetchFn: FetchFn = fetch): Promise<RepoRef | null> => {
  const res = await fetchFn(`https://registry.npmjs.org/${pkg.replace('/', '%2F')}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return null;
  const body = (await res.json()) as { repository?: string | { url?: string }; homepage?: string };
  const repoUrl = typeof body.repository === 'string' ? body.repository : body.repository?.url;
  return firstGithubRef([repoUrl, body.homepage]);
};

export const pypiToRepo = async (pkg: string, fetchFn: FetchFn = fetch): Promise<RepoRef | null> => {
  const res = await fetchFn(`https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return null;
  const body = (await res.json()) as { info?: { project_urls?: Record<string, string> | null; home_page?: string | null } };
  const urls = Object.values(body.info?.project_urls ?? {});
  return firstGithubRef([...urls, body.info?.home_page]);
};
