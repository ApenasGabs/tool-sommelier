import { detectLinks, extractHashtagHints } from './detect.js';
import { extractMediaText, type MediaOptions } from './extract/media.js';
import { fetchReelMetadata, type ExecFileFn } from './extract/reels.js';
import { fitRepo } from './fit.js';
import { createGitHubClient, type GitHubClient } from './github.js';
import { extractToolMentions, type LlmConfig } from './llm.js';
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
  /** Transcription/OCR fallback for Reels; `false` or undefined disables it. */
  media?: MediaOptions | false;
  /** Optional LLM used only when every deterministic step failed. */
  llm?: LlmConfig;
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

const directFromText = async (text: string, fetchFn: FetchFn, via?: string): Promise<ResolvedRepo[]> => {
  const links = detectLinks(text).filter((l) => l.kind !== 'instagram');
  const repos = (await Promise.all(links.map((l) => repoFromLink(l, fetchFn)))).filter((r): r is ResolvedRepo => r !== null);
  return dedupe(via ? repos.map((r) => ({ ...r, via: `${via} → ${r.via}` })) : repos);
};

const searchGuesses = async (terms: string[], github: GitHubClient, via: string): Promise<ResolvedRepo[]> => {
  const guesses: ResolvedRepo[] = [];
  for (const term of terms) {
    const top = (await github.searchRepos(term, 3).catch(() => []))[0];
    if (top) guesses.push({ owner: top.owner, name: top.name, confidence: 'low', via: `${via}:${term}` });
  }
  return dedupe(guesses);
};

/** Reels cascade: caption links → spoken/on-screen links → optional LLM names → hashtags. Stops at the first hit. */
const resolveReel = async (
  url: string,
  caption: string,
  deps: EvaluateDeps,
  fetchFn: FetchFn,
  github: GitHubClient,
  warnings: string[],
): Promise<ResolvedRepo[]> => {
  const fromCaption = await directFromText(caption, fetchFn);
  if (fromCaption.length > 0) return fromCaption;

  let mediaText = '';
  if (deps.media) {
    const media = await extractMediaText(url, { exec: deps.exec, ...deps.media });
    warnings.push(...media.skipped.map((s) => `pulado: ${s}`));
    mediaText = [media.transcript, media.ocr].filter(Boolean).join('\n');
    const fromMedia = await directFromText(mediaText, fetchFn, 'vídeo');
    if (fromMedia.length > 0) return fromMedia;
  }

  if (deps.llm && deps.llm.provider !== 'none') {
    try {
      const mentions = await extractToolMentions(deps.llm, [caption, mediaText].filter(Boolean).join('\n'), fetchFn);
      const explicit: ResolvedRepo[] = mentions
        .filter((m) => m.github)
        .map((m) => {
          const [owner = '', name = ''] = (m.github ?? '').split('/');
          return { owner, name, confidence: 'low', via: `ia:${m.name}` };
        });
      const searched = await searchGuesses(mentions.filter((m) => !m.github).map((m) => m.name), github, 'ia+busca');
      const fromLlm = dedupe([...explicit, ...searched]);
      if (fromLlm.length > 0) return fromLlm;
    } catch (err) {
      warnings.push(`IA indisponível: ${(err as Error).message}`);
    }
  }

  const fromHashtags = await searchGuesses(extractHashtagHints(caption).slice(0, 2), github, 'busca:#');
  if (fromHashtags.length === 0) warnings.push('não achei link, nome falado/na tela nem hashtag útil no post');
  return fromHashtags;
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
    repos = await resolveReel(reel.url, reel.caption, deps, fetchFn, github, warnings);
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
