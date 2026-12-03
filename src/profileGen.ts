import { stringify } from 'yaml';
import { GITHUB_API, githubHeaders } from './github.js';
import type { FetchFn, Profile, ProfileProject } from './types.js';

const TIMEOUT_MS = 15_000;
const MAX_REPOS = 30;
const MAX_DEPS = 40;
const MANIFESTS = ['package.json', 'frontend/package.json', 'requirements.txt', 'pyproject.toml'] as const;

interface RawUserRepo {
  name: string;
  full_name: string;
  fork: boolean;
  archived: boolean;
  pushed_at: string;
  language: string | null;
  topics?: string[];
}

export interface GenerateProfileOptions {
  user: string;
  months?: number;
  token?: string;
  fetchFn?: FetchFn;
  now?: Date;
}

const uniq = (values: string[]): string[] => [...new Set(values.map((v) => v.trim()).filter(Boolean))];

export const parsePackageJson = (source: string): string[] => {
  try {
    const pkg = JSON.parse(source) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const runtime = Object.keys(pkg.dependencies ?? {});
    const dev = Object.keys(pkg.devDependencies ?? {}).filter((d) => !d.startsWith('@types/'));
    return [...runtime, ...dev];
  } catch {
    return [];
  }
};

const PY_NAME = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/;

export const parseRequirements = (source: string): string[] =>
  source
    .split('\n')
    .map((line) => line.split('#')[0]?.trim() ?? '')
    .filter((line) => line && !line.startsWith('-'))
    .map((line) => PY_NAME.exec(line)?.[1] ?? '')
    .filter(Boolean);

/** Reads `dependencies = [...]` (PEP 621) and `[tool.poetry.dependencies]` keys without a TOML parser. */
export const parsePyproject = (source: string): string[] => {
  const deps: string[] = [];
  const pep621 = /dependencies\s*=\s*\[([\s\S]*?)\]/.exec(source);
  for (const m of pep621?.[1]?.matchAll(/["']([^"']+)["']/g) ?? []) {
    const name = PY_NAME.exec(m[1] ?? '')?.[1];
    if (name) deps.push(name);
  }
  const poetry = /\[tool\.poetry\.dependencies\]([\s\S]*?)(?:\n\[|$)/.exec(source);
  for (const line of poetry?.[1]?.split('\n') ?? []) {
    const name = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(line)?.[1];
    if (name && name.toLowerCase() !== 'python') deps.push(name);
  }
  return deps;
};

const parseManifest = (path: (typeof MANIFESTS)[number], source: string): string[] => {
  if (path.endsWith('package.json')) return parsePackageJson(source);
  if (path === 'requirements.txt') return parseRequirements(source);
  return parsePyproject(source);
};

export const generateProfile = async (opts: GenerateProfileOptions): Promise<{ profile: Profile; warnings: string[] }> => {
  const fetchFn = opts.fetchFn ?? fetch;
  const token = opts.token ?? process.env.GITHUB_TOKEN ?? '';
  const now = opts.now ?? new Date();
  const cutoff = now.getTime() - (opts.months ?? 12) * 30 * 86_400_000;
  const warnings: string[] = [];
  if (!token.trim()) warnings.push('GITHUB_TOKEN ausente: limite de 60 requisições/hora pode ser atingido');

  const get = (path: string, accept?: string): Promise<Response> =>
    fetchFn(`${GITHUB_API}${path}`, { headers: githubHeaders(token, accept), signal: AbortSignal.timeout(TIMEOUT_MS) });

  const reposRes = await get(`/users/${encodeURIComponent(opts.user)}/repos?per_page=100&type=owner&sort=pushed`);
  if (!reposRes.ok) throw new Error(`GitHub ${reposRes.status} ao listar repositórios de ${opts.user}`);
  const repos = ((await reposRes.json()) as RawUserRepo[])
    .filter((r) => !r.fork && !r.archived && new Date(r.pushed_at).getTime() >= cutoff)
    .slice(0, MAX_REPOS);

  const projects: ProfileProject[] = [];
  for (const repo of repos) {
    const deps: string[] = [];
    const languages = new Set<string>(repo.language ? [repo.language] : []);
    for (const path of MANIFESTS) {
      const res = await get(`/repos/${repo.full_name}/contents/${path}`, 'application/vnd.github.raw+json').catch(() => null);
      if (!res?.ok) continue;
      const parsed = parseManifest(path, await res.text());
      deps.push(...parsed);
      if (parsed.length > 0) languages.add(path.endsWith('package.json') ? 'JavaScript' : 'Python');
    }
    projects.push({
      name: repo.name,
      languages: uniq([...languages]),
      topics: uniq(repo.topics ?? []),
      dependencies: uniq(deps).slice(0, MAX_DEPS),
    });
  }

  const topicCount = new Map<string, number>();
  for (const p of projects) for (const t of p.topics ?? []) topicCount.set(t, (topicCount.get(t) ?? 0) + 1);
  const interests = [...topicCount.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([t]) => t);

  // Most users do not tag repos with topics: shared dependencies are the next best signal of interest.
  if (interests.length < 5) {
    const depCount = new Map<string, number>();
    for (const p of projects) for (const d of p.dependencies ?? []) depCount.set(d, (depCount.get(d) ?? 0) + 1);
    const shared = [...depCount.entries()].filter(([d, n]) => n >= 3 && !interests.includes(d)).sort((a, b) => b[1] - a[1]);
    interests.push(...shared.map(([d]) => d));
  }

  if (projects.length === 0) warnings.push(`nenhum repositório ativo encontrado para ${opts.user}`);
  return { profile: { interests: interests.slice(0, 15), projects }, warnings };
};

export const profileToYaml = (profile: Profile, user: string): string =>
  `# Generated by tool-sommelier for github.com/${user} — edit freely.\n${stringify(profile)}`;
