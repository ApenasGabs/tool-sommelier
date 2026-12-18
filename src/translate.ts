import type { EvaluationResult, FetchFn, PostOverview, ReadmeDigestData, ToolEvaluation } from './types.js';

/** Free machine translation used when the LLM is off, so the message is not left in English. */
export type TranslateProvider = 'none' | 'mymemory' | 'libretranslate';

export interface TranslateConfig {
  provider: TranslateProvider;
  /** Target language, e.g. `pt-BR`. */
  target: string;
  /** MyMemory: optional contact e-mail, raises the free quota from ~5k to ~50k chars/day. */
  email?: string;
  /** LibreTranslate: instance URL (self-hosted or public). */
  baseUrl?: string;
  /** LibreTranslate: API key, when the instance requires one. */
  apiKey?: string;
}

const SOURCE_LANG = 'en';
/** MyMemory rejects queries above 500 bytes. */
const MAX_CHUNK_BYTES = 450;
const MAX_CACHE = 500;
const REQUEST_TIMEOUT_MS = 10_000;

const COMMAND_RE =
  /^\s*(\$|>|#!|npm|npx|pnpm|yarn|bun|bunx|deno|node|pip|pipx|uv|uvx|python3?|cargo|go|brew|curl|wget|docker|podman|kubectl|helm|git|apt(-get)?|sudo|make|cd|mkdir|export|winget|scoop|choco|gem|composer|dotnet|mvn|gradle|powershell|pwsh|irm|iwr)\b/i;
const PORTUGUESE_RE = /ção|ções|ões|\b(não|você|para|também|então|está|são)\b/i;

/** Common README section titles, translated locally (no quota spent, works offline). */
const SECTION_TITLES_PT: Record<string, string> = {
  install: 'Instalação',
  installation: 'Instalação',
  installing: 'Instalação',
  setup: 'Configuração',
  usage: 'Uso',
  'quick start': 'Início rápido',
  quickstart: 'Início rápido',
  'getting started': 'Primeiros passos',
  'get started': 'Primeiros passos',
  'how to use': 'Como usar',
  'how it works': 'Como funciona',
  examples: 'Exemplos',
  example: 'Exemplo',
  features: 'Recursos',
};

export const translateSectionTitle = (title: string, target: string): string | null =>
  target.toLowerCase().startsWith('pt') ? SECTION_TITLES_PT[title.trim().toLowerCase().replace(/[:!.]+$/, '')] ?? null : null;

export const translateConfigFromEnv = (env: NodeJS.ProcessEnv = process.env, locale = 'pt-BR'): TranslateConfig => {
  const target = locale;
  if (target.toLowerCase().startsWith(SOURCE_LANG)) return { provider: 'none', target };
  const provider = (env.SOMMELIER_TRANSLATE ?? 'mymemory').toLowerCase();
  if (provider === 'mymemory') return { provider, target, email: env.MYMEMORY_EMAIL?.trim() || undefined };
  if (provider === 'libretranslate' && env.LIBRETRANSLATE_URL?.trim()) {
    return { provider, target, baseUrl: env.LIBRETRANSLATE_URL.trim(), apiKey: env.LIBRETRANSLATE_API_KEY?.trim() || undefined };
  }
  return { provider: 'none', target };
};

export const isTranslateEnabled = (cfg: TranslateConfig | undefined): cfg is TranslateConfig =>
  Boolean(cfg && cfg.provider !== 'none');

/** Commands, paths and text that is already Portuguese are kept as they are. */
export const shouldTranslate = (text: string): boolean => {
  const trimmed = text.trim();
  if (trimmed.length < 3 || !/[A-Za-z]{3}/.test(trimmed)) return false;
  if (COMMAND_RE.test(trimmed)) return false;
  if (!/\s/.test(trimmed)) return false;
  return !PORTUGUESE_RE.test(trimmed);
};

/** Splits on sentence boundaries so each request stays under the provider's size limit. */
export const chunkText = (text: string, maxBytes = MAX_CHUNK_BYTES): string[] => {
  const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');
  if (bytes(text) <= maxBytes) return [text];
  const sentences = text.match(/[^.!?]+[.!?]*\s*/g) ?? [text];
  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && bytes(current + sentence) > maxBytes) {
      chunks.push(current.trim());
      current = '';
    }
    if (bytes(sentence) > maxBytes) {
      let rest = sentence;
      while (bytes(rest) > maxBytes) {
        const cut = rest.lastIndexOf(' ', maxBytes) > 0 ? rest.lastIndexOf(' ', maxBytes) : maxBytes;
        chunks.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut);
      }
      current = rest;
    } else {
      current += sentence;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
};

const ENTITIES: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' };

/** Provider output is untrusted: decode basic entities, drop control chars and cap the length. */
export const sanitizeTranslation = (translated: string, original: string): string | null => {
  const clean = translated
    .replace(/&(amp|quot|#39|lt|gt);/g, (m) => ENTITIES[m] ?? m)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .trim();
  if (!clean || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(clean)) return null;
  return clean.slice(0, original.length * 2 + 60);
};

class QuotaExceededError extends Error {}

const cache = new Map<string, string>();
const remember = (key: string, value: string): void => {
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
  cache.set(key, value);
};

export const clearTranslationCache = (): void => cache.clear();

const translateChunk = async (cfg: TranslateConfig, text: string, fetchFn: FetchFn): Promise<string | null> => {
  if (cfg.provider === 'mymemory') {
    const params = new URLSearchParams({ q: text, langpair: `${SOURCE_LANG}|${cfg.target}` });
    if (cfg.email) params.set('de', cfg.email);
    const res = await fetchFn(`https://api.mymemory.translated.net/get?${params.toString()}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 429) throw new QuotaExceededError('MyMemory quota');
    if (!res.ok) return null;
    const body = (await res.json()) as { responseStatus?: number | string; quotaFinished?: boolean; responseData?: { translatedText?: unknown } };
    if (body.quotaFinished || Number(body.responseStatus) === 429) throw new QuotaExceededError('MyMemory quota');
    if (Number(body.responseStatus) !== 200) return null;
    const out = body.responseData?.translatedText;
    if (typeof out === 'string' && /MYMEMORY WARNING/i.test(out)) throw new QuotaExceededError('MyMemory quota');
    return typeof out === 'string' ? sanitizeTranslation(out, text) : null;
  }
  if (cfg.provider === 'libretranslate') {
    const res = await fetchFn(`${(cfg.baseUrl ?? '').replace(/\/$/, '')}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: text, source: SOURCE_LANG, target: cfg.target.split('-')[0], format: 'text', api_key: cfg.apiKey }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 429) throw new QuotaExceededError('LibreTranslate rate limit');
    if (!res.ok) return null;
    const body = (await res.json()) as { translatedText?: unknown };
    return typeof body.translatedText === 'string' ? sanitizeTranslation(body.translatedText, text) : null;
  }
  return null;
};

/**
 * Translates each text independently; anything that fails (network, quota, odd answer)
 * keeps the original text, so the message never breaks because of the translator.
 * Returns `translated: true` only when at least one text actually changed.
 */
export const translateTexts = async (
  cfg: TranslateConfig | undefined,
  texts: string[],
  fetchFn: FetchFn = fetch,
): Promise<{ texts: string[]; translated: boolean }> => {
  if (!isTranslateEnabled(cfg)) return { texts, translated: false };
  const out: string[] = [];
  let translated = false;
  let stopped = false;
  for (const text of texts) {
    if (stopped || !shouldTranslate(text)) {
      out.push(text);
      continue;
    }
    const key = `${cfg.provider}:${cfg.target}:${text}`;
    const cached = cache.get(key);
    if (cached !== undefined) {
      out.push(cached);
      translated ||= cached !== text;
      continue;
    }
    try {
      const parts: string[] = [];
      for (const chunk of chunkText(text)) {
        const piece = await translateChunk(cfg, chunk, fetchFn);
        if (piece === null) throw new Error('translation failed');
        parts.push(piece);
      }
      const result = parts.join(' ');
      remember(key, result);
      out.push(result);
      translated ||= result !== text;
    } catch (err) {
      if (err instanceof QuotaExceededError) stopped = true;
      out.push(text);
    }
  }
  return { texts: out, translated };
};

/** Translates the human-readable parts of a README digest; install steps are left alone when they are commands. */
export const translateDigest = async (
  cfg: TranslateConfig | undefined,
  digest: ReadmeDigestData,
  fetchFn: FetchFn = fetch,
): Promise<{ digest: ReadmeDigestData; translated: boolean }> => {
  if (!isTranslateEnabled(cfg)) return { digest, translated: false };
  const steps = digest.gettingStarted?.steps ?? [];
  const localTitle = digest.gettingStarted ? translateSectionTitle(digest.gettingStarted.section, cfg.target) : null;
  const input = [digest.intro ?? '', ...digest.features, localTitle ? '' : digest.gettingStarted?.section ?? '', ...steps];
  const { texts, translated } = await translateTexts(cfg, input, fetchFn);
  let i = 0;
  const intro = digest.intro === null ? (i++, null) : texts[i++] ?? digest.intro;
  const features = digest.features.map((f) => texts[i++] ?? f);
  const sectionText = texts[i++] ?? '';
  const section = localTitle ?? sectionText;
  const translatedSteps = steps.map((s) => texts[i++] ?? s);
  return {
    digest: {
      ...digest,
      intro,
      features,
      gettingStarted: digest.gettingStarted ? { section: section || digest.gettingStarted.section, steps: translatedSteps } : null,
    },
    translated: translated || Boolean(localTitle),
  };
};

const translateTool = async (cfg: TranslateConfig, tool: ToolEvaluation, fetchFn: FetchFn): Promise<ToolEvaluation> => {
  const { explanation, repo } = tool;
  // The LLM summary is already in the target language; nothing else from the README is shown then.
  if (explanation.summary) return tool;
  const next = { ...explanation };
  let translated = false;
  if (explanation.digest) {
    const out = await translateDigest(cfg, explanation.digest, fetchFn);
    next.digest = out.digest;
    translated = out.translated;
  }
  // Mirrors render: the description is shown only when the README has no intro.
  if (!explanation.digest?.intro && repo.description) {
    const out = await translateTexts(cfg, [repo.description], fetchFn);
    if (out.translated && out.texts[0]) {
      next.description = out.texts[0];
      translated = true;
    }
  }
  if (translated) next.translatedBy = cfg.provider;
  return { ...tool, explanation: next };
};

const translatePostOverview = async (
  cfg: TranslateConfig,
  overview: PostOverview,
  fetchFn: FetchFn,
): Promise<PostOverview> => {
  if (overview.generatedByLlm) return overview;
  const input = [overview.summary, overview.transcriptExcerpt ?? ''];
  const { texts, translated } = await translateTexts(cfg, input, fetchFn);
  if (!translated) return overview;
  return {
    ...overview,
    summary: texts[0] ?? overview.summary,
    ...(overview.transcriptExcerpt !== undefined ? { transcriptExcerpt: texts[1] ?? overview.transcriptExcerpt } : {}),
    translatedBy: cfg.provider,
  };
};

/**
 * Delivery step, not analysis: returns a copy of the result where only the excerpts the message
 * will show are translated. The evaluation itself (and the JSON result) stays in the original language.
 */
export const translateMessage = async (
  result: EvaluationResult,
  cfg: TranslateConfig | undefined,
  fetchFn: FetchFn = fetch,
): Promise<EvaluationResult> => {
  if (!isTranslateEnabled(cfg)) return result;
  if (result.tools.length === 0) {
    if (!result.postOverview) return result;
    const postOverview = await translatePostOverview(cfg, result.postOverview, fetchFn);
    return postOverview === result.postOverview ? result : { ...result, postOverview };
  }
  const tools: ToolEvaluation[] = [];
  for (const tool of result.tools) tools.push(await translateTool(cfg, tool, fetchFn));
  return { ...result, tools };
};
