import { detectLinks, extractHashtagHints } from './detect.js';
import { fetchReelMetadata, type ExecFileFn } from './extract/reels.js';
import { fitRepo } from './fit.js';
import { createGitHubClient, type GitHubClient } from './github.js';
import { hasProfileData } from './profile.js';
import { npmToRepo, pypiToRepo } from './registries.js';
import { scoreRepo } from './score.js';
import type { DetectedLink, EvaluationResult, FetchFn, Profile, ResolvedRepo, SourceInfo, ToolEvaluation } from './types.js';
import { decideVerdict } from './verdict.js';

export const MAX_TOOLS = 5;

export class UnsupportedInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedInputError';
  }
}

export interface EvaluateDeps {
  fetchFn?: FetchFn;
  github?: GitHubClient;
  exec?: ExecFileFn;
  profile?: Profile;
  now?: () => Date;
}

const repoFromLink = async (link: DetectedLink, fetchFn: FetchFn): Promise<ResolvedRepo | null> => {
  if (link.kind === 'github') {
    const [owner = '', name = ''] = link.id.split('/');
    return { owner, name, confidence: 'high', via: 'github link' };
  }
  if (link.kind === 'npm') {
    const ref = await npmToRepo(link.id, fetchFn).catch(() => null);
    return ref ? { ...ref, confidence: 'high', via: `npm:${link.id}` } : null;
  }
  if (link.kind === 'pypi') {
    const ref = await pypiToRepo(link.id, fetchFn).catch(() => null);
    return ref ? { ...ref, confidence: 'high', via: `pypi:${link.id}` } : null;
  }
  return null;
};

const dedupe = (repos: ResolvedRepo[]): ResolvedRepo[] => {
  const seen = new Set<string>();
  return repos.filter((r) => {
    const key = `${r.owner}/${r.name}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const resolveFromText = async (
  text: string,
  fetchFn: FetchFn,
  github: GitHubClient,
  warnings: string[],
): Promise<ResolvedRepo[]> => {
  const links = detectLinks(text).filter((l) => l.kind !== 'instagram');
  const direct = (await Promise.all(links.map((l) => repoFromLink(l, fetchFn)))).filter(
    (r): r is ResolvedRepo => r !== null,
  );
  if (direct.length > 0) return dedupe(direct);

  const hints = extractHashtagHints(text).slice(0, 2);
  const guesses: ResolvedRepo[] = [];
  for (const hint of hints) {
    const hits = await github.searchRepos(hint, 3).catch(() => []);
    const top = hits[0];
    if (top) guesses.push({ owner: top.owner, name: top.name, confidence: 'low', via: `search:#${hint}` });
  }
  if (guesses.length === 0) warnings.push('o post não tem link de repositório nem hashtags úteis');
  return dedupe(guesses);
};

export const evaluateUrl = async (input: string, deps: EvaluateDeps = {}): Promise<EvaluationResult> => {
  const started = Date.now();
  const fetchFn = deps.fetchFn ?? fetch;
  const github = deps.github ?? createGitHubClient(fetchFn);
  const profile = deps.profile ?? {};
  const now = deps.now ?? (() => new Date());
  const warnings: string[] = [];

  const link = detectLinks(input)[0];
  if (!link) {
    throw new UnsupportedInputError('URL não suportada. Envie um link de Instagram (Reels/post), GitHub, npm ou PyPI.');
  }

  let source: SourceInfo = { kind: link.kind, url: link.url };
  let repos: ResolvedRepo[];

  if (link.kind === 'instagram') {
    const reel = await fetchReelMetadata(link.url, deps.exec);
    source = { ...source, url: reel.url, author: reel.author, caption: reel.caption };
    repos = await resolveFromText(reel.caption, fetchFn, github, warnings);
  } else {
    const resolved = await repoFromLink(link, fetchFn);
    if (!resolved) warnings.push(`não achei o repositório de ${link.id}`);
    repos = resolved ? [resolved] : [];
  }

  if (repos.length > MAX_TOOLS) {
    warnings.push(`${repos.length} ferramentas encontradas; avaliando só as ${MAX_TOOLS} primeiras`);
    repos = repos.slice(0, MAX_TOOLS);
  }

  const withProfile = hasProfileData(profile);
  const tools: ToolEvaluation[] = [];
  for (const ref of repos) {
    try {
      const repo = await github.getRepo(ref);
      const health = scoreRepo(repo, now());
      const fit = fitRepo(repo, profile);
      tools.push({ repo, confidence: ref.confidence, via: ref.via, health, fit, verdict: decideVerdict(health, fit, withProfile) });
    } catch (err) {
      warnings.push(`falha ao avaliar ${ref.owner}/${ref.name}: ${(err as Error).message}`);
    }
  }

  return { input, source, tools, warnings, evaluatedAt: now().toISOString(), durationMs: Date.now() - started };
};

/** Small TTL cache so repeated links (common in groups) do not hit the APIs again. */
export const createCachedEvaluator = (deps: EvaluateDeps = {}, ttlMs = 6 * 60 * 60 * 1000) => {
  const cache = new Map<string, { at: number; result: EvaluationResult }>();
  return async (input: string): Promise<EvaluationResult> => {
    const key = detectLinks(input)[0]?.url ?? input;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.result;
    const result = await evaluateUrl(input, deps);
    if (result.tools.length > 0) cache.set(key, { at: Date.now(), result });
    return result;
  };
};
