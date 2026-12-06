import { detectLinks, detectRepoHeaders, extractHashtagHints } from './detect.js';
import { extractMediaText, type MediaOptions } from './extract/media.js';
import { fetchReelMetadata, type ExecFileFn } from './extract/reels.js';
import { fitRepo } from './fit.js';
import { createGitHubClient, type GitHubClient } from './github.js';
import { extractToolMentions, summarizeReadme, type LlmConfig } from './llm.js';
import { extractNameCandidates, nameMatches, type NameCandidate } from './names.js';
import { hasProfileData } from './profile.js';
import { digestReadme, sharedTerms } from './readme.js';
import { npmToRepo, pypiToRepo } from './registries.js';
import { scoreRepo } from './score.js';
import type {
  DetectedLink,
  EvaluationResult,
  Explanation,
  FetchFn,
  Profile,
  RepoRef,
  ResolvedRepo,
  SourceInfo,
  ToolEvaluation,
} from './types.js';
import { decideVerdict } from './verdict.js';

export const MAX_TOOLS = 5;
/** Minimum distinct terms shared by the post and the README to trust a name-based match. */
export const MIN_SHARED_TERMS = 4;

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
  /** Optional LLM: tool names as a last resort and a pt-BR README summary. */
  llm?: LlmConfig;
  now?: () => Date;
}

const refKey = (r: RepoRef): string => `${r.owner}/${r.name}`.toLowerCase();

const repoFromLink = async (link: DetectedLink, fetchFn: FetchFn): Promise<ResolvedRepo | null> => {
  if (link.kind === 'github') {
    const [owner = '', name = ''] = link.id.split('/');
    return { owner, name, confidence: 'high', via: 'github link', evidence: ['link direto do GitHub'] };
  }
  if (link.kind === 'npm') {
    const ref = await npmToRepo(link.id, fetchFn).catch(() => null);
    return ref ? { ...ref, confidence: 'high', via: `npm:${link.id}`, evidence: [`pacote npm ${link.id}`] } : null;
  }
  if (link.kind === 'pypi') {
    const ref = await pypiToRepo(link.id, fetchFn).catch(() => null);
    return ref ? { ...ref, confidence: 'high', via: `pypi:${link.id}`, evidence: [`pacote PyPI ${link.id}`] } : null;
  }
  return null;
};

const dedupe = (repos: ResolvedRepo[]): ResolvedRepo[] => {
  const seen = new Set<string>();
  return repos.filter((r) => {
    if (seen.has(refKey(r))) return false;
    seen.add(refKey(r));
    return true;
  });
};

interface Ctx {
  deps: EvaluateDeps;
  fetchFn: FetchFn;
  github: GitHubClient;
  warnings: string[];
  readmes: Map<string, string | null>;
}

const readmeOf = async (ctx: Ctx, ref: RepoRef): Promise<string | null> => {
  const key = refKey(ref);
  if (!ctx.readmes.has(key)) ctx.readmes.set(key, await ctx.github.getReadme(ref).catch(() => null));
  return ctx.readmes.get(key) ?? null;
};

const directFromText = async (text: string, ctx: Ctx, where?: string): Promise<ResolvedRepo[]> => {
  const links = detectLinks(text).filter((l) => l.kind !== 'instagram');
  const repos = (await Promise.all(links.map((l) => repoFromLink(l, ctx.fetchFn)))).filter((r): r is ResolvedRepo => r !== null);
  return dedupe(where ? repos.map((r) => ({ ...r, via: `${where} → ${r.via}`, evidence: [`link encontrado no ${where}`] })) : repos);
};

/** "owner / repo" read from the screen: kept only when the repo exists and its README matches the post. */
const repoHeadersFromScreen = async (ocr: string, postText: string, ctx: Ctx): Promise<ResolvedRepo[]> => {
  const accepted: ResolvedRepo[] = [];
  for (const header of detectRepoHeaders(ocr)) {
    const ref = { owner: header.owner, name: header.name };
    const readme = await readmeOf(ctx, ref);
    if (!readme) continue;
    const shared = sharedTerms(postText, readme);
    if (shared.length < MIN_SHARED_TERMS) continue;
    accepted.push({
      ...ref,
      confidence: 'high',
      via: 'tela → github',
      evidence: [`"${header.owner} / ${header.name}" na tela`, `README bate com o post em ${shared.length} termos (${shared.slice(0, 4).join(', ')})`],
    });
  }
  return accepted;
};

/**
 * Searches GitHub for each candidate name and picks, among repositories with a matching name,
 * the one whose README shares the most vocabulary with the post (homonyms are common).
 */
interface NameHit extends ResolvedRepo {
  /** Exact repo name for a candidate cited explicitly ("link do X"). */
  strongMention: boolean;
}

const resolveByNames = async (candidates: NameCandidate[], postText: string, ctx: Ctx): Promise<ResolvedRepo[]> => {
  const resolved: NameHit[] = [];
  for (const candidate of candidates) {
    const hits = (await ctx.github.searchRepos(candidate.name, 8).catch(() => []))
      .map((h) => ({ ...h, match: nameMatches(candidate.name, h.name) }))
      .filter((h) => h.match !== null)
      .slice(0, 3);
    let best: { ref: RepoRef; score: number; shared: string[]; exact: boolean } | null = null;
    for (const hit of hits) {
      const readme = (await readmeOf(ctx, hit)) ?? '';
      const shared = sharedTerms(postText, readme);
      const exact = hit.match === 'exact';
      const score = (exact ? 3 : 1) + Math.min(shared.length, 15) * 0.5 + Math.log10(Math.max(hit.stars, 1));
      if (!best || score > best.score) best = { ref: { owner: hit.owner, name: hit.name }, score, shared, exact };
    }
    if (!best) continue;
    const confident = best.exact && best.shared.length >= MIN_SHARED_TERMS;
    resolved.push({
      ...best.ref,
      strongMention: best.exact && candidate.score >= 3,
      confidence: confident ? 'high' : 'low',
      via: `nome:${candidate.name}`,
      evidence: [
        ...candidate.reasons,
        best.shared.length > 0
          ? `README bate com o post em ${best.shared.length} termos (${best.shared.slice(0, 6).join(', ')})`
          : 'README sem termos em comum com o post',
      ],
    });
  }
  return selectNameHits(dedupe(resolved) as NameHit[], ctx);
};

const normalizeName = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Keeps only trustworthy name matches: confirmed ones (minus components mentioned inside another confirmed
 * tool's README, e.g. "Resend" inside Mailflare), or at most one strongly cited exact-name guess.
 */
const selectNameHits = async (hits: NameHit[], ctx: Ctx): Promise<ResolvedRepo[]> => {
  const strip = ({ strongMention: _ignored, ...rest }: NameHit): ResolvedRepo => rest;
  const confirmed = hits.filter((h) => h.confidence === 'high');
  if (confirmed.length > 0) {
    const kept: NameHit[] = [];
    for (const hit of confirmed) {
      let isComponent = false;
      for (const parent of kept) {
        const readme = normalizeName((await readmeOf(ctx, parent)) ?? '');
        if (readme.includes(normalizeName(hit.name))) isComponent = true;
      }
      if (!isComponent) kept.push(hit);
    }
    return kept.map(strip);
  }
  const guess = hits.find((h) => h.strongMention);
  return guess ? [strip(guess)] : [];
};

/** Reels cascade, cheapest first; stops as soon as something solid is found. */
const resolveReel = async (url: string, caption: string, author: string | undefined, ctx: Ctx): Promise<ResolvedRepo[]> => {
  const exclude = author ? [author] : [];

  const fromCaptionLinks = await directFromText(caption, ctx);
  if (fromCaptionLinks.length > 0) return fromCaptionLinks;

  const captionNames = extractNameCandidates([caption], exclude);
  const fromCaptionNames = await resolveByNames(captionNames, caption, ctx);
  if (fromCaptionNames.some((r) => r.confidence === 'high')) return fromCaptionNames.filter((r) => r.confidence === 'high');

  let transcript = '';
  let ocr = '';
  if (ctx.deps.media) {
    const media = await extractMediaText(url, { exec: ctx.deps.exec, ...ctx.deps.media });
    ctx.warnings.push(...media.skipped.map((s) => `pulado: ${s}`));
    transcript = media.transcript;
    ocr = media.ocr;
    const fromMediaLinks = await directFromText([transcript, ocr].join('\n'), ctx, 'vídeo');
    if (fromMediaLinks.length > 0) return fromMediaLinks;
    const fromScreen = await repoHeadersFromScreen(ocr, [caption, transcript, ocr].join('\n'), ctx);
    if (fromScreen.length > 0) return fromScreen;
  }

  const allText = [caption, transcript, ocr].filter(Boolean).join('\n');
  if (transcript || ocr) {
    const fromAllNames = await resolveByNames(extractNameCandidates([caption, transcript, ocr], exclude), allText, ctx);
    if (fromAllNames.length > 0) return fromAllNames;
  } else if (fromCaptionNames.length > 0) {
    return fromCaptionNames;
  }

  if (ctx.deps.llm && ctx.deps.llm.provider !== 'none') {
    try {
      const mentions = await extractToolMentions(ctx.deps.llm, allText, ctx.fetchFn);
      const fromLlm = await resolveByNames(
        mentions.map((m) => ({ name: m.github?.split('/')[1] ?? m.name, score: 3, reasons: [`IA identificou "${m.name}"`] })),
        allText,
        ctx,
      );
      if (fromLlm.length > 0) return fromLlm.map((r) => ({ ...r, confidence: 'low', via: r.via.replace(/^nome:/, 'ia:') }));
    } catch (err) {
      ctx.warnings.push(`IA indisponível: ${(err as Error).message}`);
    }
  }

  const guesses: ResolvedRepo[] = [];
  for (const tag of extractHashtagHints(caption).slice(0, 2)) {
    const top = (await ctx.github.searchRepos(tag, 3).catch(() => []))[0];
    if (!top) continue;
    // A hashtag alone is weak evidence: keep the guess only when its README talks about the same things as the post.
    const shared = sharedTerms(allText, (await readmeOf(ctx, top)) ?? '');
    if (shared.length < MIN_SHARED_TERMS) continue;
    guesses.push({
      owner: top.owner,
      name: top.name,
      confidence: 'low',
      via: `busca:#${tag}`,
      evidence: [`hashtag #${tag}`, `README bate com o post em ${shared.length} termos (${shared.slice(0, 4).join(', ')})`],
    });
  }
  if (guesses.length === 0) ctx.warnings.push('não achei link, nome de ferramenta nem hashtag útil no post');
  return dedupe(guesses);
};

const explain = async (ref: RepoRef, description: string | null, ctx: Ctx): Promise<Explanation> => {
  const readme = await readmeOf(ctx, ref);
  if (!readme) return { digest: null };
  const explanation: Explanation = { digest: digestReadme(readme, description) };
  if (ctx.deps.llm && ctx.deps.llm.provider !== 'none') {
    const summary = await summarizeReadme(ctx.deps.llm, readme, ctx.fetchFn).catch(() => null);
    if (summary) explanation.summary = summary;
  }
  return explanation;
};

export const evaluateUrl = async (input: string, deps: EvaluateDeps = {}): Promise<EvaluationResult> => {
  const started = Date.now();
  const fetchFn = deps.fetchFn ?? fetch;
  const github = deps.github ?? createGitHubClient(fetchFn);
  const profile = deps.profile ?? {};
  const now = deps.now ?? (() => new Date());
  const ctx: Ctx = { deps, fetchFn, github, warnings: [], readmes: new Map() };

  const link = detectLinks(input)[0];
  if (!link) {
    throw new UnsupportedInputError('URL não suportada. Envie um link de Instagram (Reels/post), GitHub, npm ou PyPI.');
  }

  let source: SourceInfo = { kind: link.kind, url: link.url };
  let repos: ResolvedRepo[];

  if (link.kind === 'instagram') {
    const reel = await fetchReelMetadata(link.url, deps.exec);
    source = { ...source, url: reel.url, author: reel.author, caption: reel.caption };
    repos = await resolveReel(reel.url, reel.caption, reel.author, ctx);
  } else {
    const resolved = await repoFromLink(link, fetchFn);
    if (!resolved) ctx.warnings.push(`não achei o repositório de ${link.id}`);
    repos = resolved ? [resolved] : [];
  }

  if (repos.length > MAX_TOOLS) {
    ctx.warnings.push(`${repos.length} ferramentas encontradas; avaliando só as ${MAX_TOOLS} primeiras`);
    repos = repos.slice(0, MAX_TOOLS);
  }

  const withProfile = hasProfileData(profile);
  const tools: ToolEvaluation[] = [];
  for (const ref of repos) {
    try {
      const repo = await github.getRepo(ref);
      const health = scoreRepo(repo, now());
      const fit = fitRepo(repo, profile);
      tools.push({
        repo,
        confidence: ref.confidence,
        via: ref.via,
        evidence: ref.evidence ?? [],
        explanation: await explain(ref, repo.description, ctx),
        health,
        fit,
        verdict: decideVerdict(health, fit, withProfile),
      });
    } catch (err) {
      ctx.warnings.push(`falha ao avaliar ${ref.owner}/${ref.name}: ${(err as Error).message}`);
    }
  }

  return { input, source, tools, warnings: ctx.warnings, evaluatedAt: now().toISOString(), durationMs: Date.now() - started };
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
