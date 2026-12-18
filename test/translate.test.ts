import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chunkText,
  clearTranslationCache,
  sanitizeTranslation,
  shouldTranslate,
  translateConfigFromEnv,
  translateDigest,
  translateSectionTitle,
  translateMessage,
  translateTexts,
  type TranslateConfig,
} from '../src/translate.js';
import { renderText } from '../src/render.js';
import type { EvaluationResult, FetchFn } from '../src/types.js';

const MM: TranslateConfig = { provider: 'mymemory', target: 'pt-BR' };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Fake MyMemory: prefixes the query with "PT:" so tests can see what was translated. */
const fakeMyMemory = (): FetchFn & { calls: string[] } => {
  const calls: string[] = [];
  const fn = (async (url: string | URL | Request) => {
    const q = new URL(String(url)).searchParams.get('q') ?? '';
    calls.push(q);
    return json({ responseStatus: 200, quotaFinished: false, responseData: { translatedText: `PT:${q}` } });
  }) as FetchFn & { calls: string[] };
  fn.calls = calls;
  return fn;
};

beforeEach(() => clearTranslationCache());

describe('translateConfigFromEnv', () => {
  it('defaults to MyMemory for pt-BR and turns off for en', () => {
    expect(translateConfigFromEnv({}, 'pt-BR')).toEqual({ provider: 'mymemory', target: 'pt-BR', email: undefined });
    expect(translateConfigFromEnv({}, 'en').provider).toBe('none');
    expect(translateConfigFromEnv({ SOMMELIER_TRANSLATE: 'none' }, 'pt-BR').provider).toBe('none');
  });

  it('requires a URL for LibreTranslate', () => {
    expect(translateConfigFromEnv({ SOMMELIER_TRANSLATE: 'libretranslate' }, 'pt-BR').provider).toBe('none');
    expect(translateConfigFromEnv({ SOMMELIER_TRANSLATE: 'libretranslate', LIBRETRANSLATE_URL: 'http://lt:5000' }, 'pt-BR')).toMatchObject({
      provider: 'libretranslate',
      baseUrl: 'http://lt:5000',
    });
  });
});

describe('shouldTranslate', () => {
  it('skips commands, single tokens and Portuguese text', () => {
    expect(shouldTranslate('npm install -g bun')).toBe(false);
    expect(shouldTranslate('curl -fsSL https://bun.sh/install | bash')).toBe(false);
    expect(shouldTranslate('bun')).toBe(false);
    expect(shouldTranslate('Uma ferramenta para automação de testes')).toBe(false);
    expect(shouldTranslate('powershell -c "irm bun.sh/install.ps1 | iex"')).toBe(false);
    expect(shouldTranslate('A fast JavaScript runtime')).toBe(true);
  });

  it('translates common section titles locally without calling the API', () => {
    expect(translateSectionTitle('Install', 'pt-BR')).toBe('Instalação');
    expect(translateSectionTitle('Getting Started:', 'pt-BR')).toBe('Primeiros passos');
    expect(translateSectionTitle('Install', 'es')).toBeNull();
    expect(translateSectionTitle('Weird heading', 'pt-BR')).toBeNull();
  });
});

describe('chunkText', () => {
  it('keeps every chunk under the byte limit, splitting on sentences', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} explains a feature.`).join(' ');
    const chunks = chunkText(text, 120);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(Buffer.byteLength(c)).toBeLessThanOrEqual(120);
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(text);
  });
});

describe('sanitizeTranslation', () => {
  it('decodes entities, drops control chars, rejects quota warnings and caps length', () => {
    expect(sanitizeTranslation('It&#39;s &amp; ok\u0007', 'x'.repeat(20))).toBe("It's & ok");
    expect(sanitizeTranslation('MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS', 'hello')).toBeNull();
    expect(sanitizeTranslation('a'.repeat(1000), 'hello world')?.length).toBe(11 * 2 + 60);
  });
});

describe('translateTexts', () => {
  it('translates prose, keeps commands and caches repeated texts', async () => {
    const fetchFn = fakeMyMemory();
    const out = await translateTexts(MM, ['A fast runtime', 'npm i bun', 'A fast runtime'], fetchFn);
    expect(out).toEqual({ texts: ['PT:A fast runtime', 'npm i bun', 'PT:A fast runtime'], translated: true });
    expect(fetchFn.calls).toEqual(['A fast runtime']);
  });

  it('falls back to the original text on HTTP errors and network failures', async () => {
    const failing = vi.fn(async () => json({}, 500)) as unknown as FetchFn;
    expect(await translateTexts(MM, ['Some english text'], failing)).toEqual({ texts: ['Some english text'], translated: false });
    const throwing = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as FetchFn;
    expect(await translateTexts(MM, ['Some english text'], throwing)).toEqual({ texts: ['Some english text'], translated: false });
  });

  it('stops calling the provider after the quota is exhausted', async () => {
    const quota = vi.fn(async () =>
      json({ responseStatus: 200, quotaFinished: false, responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' } }),
    );
    const out = await translateTexts(MM, ['First english text', 'Second english text'], quota as unknown as FetchFn);
    expect(out.texts).toEqual(['First english text', 'Second english text']);
    expect(quota).toHaveBeenCalledTimes(1);
  });

  it('sends the e-mail to MyMemory when configured, and posts to LibreTranslate', async () => {
    const mm = fakeMyMemory();
    const urls: string[] = [];
    const spy = (async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url));
      return mm(url, init);
    }) as FetchFn;
    await translateTexts({ ...MM, email: 'me@example.com' }, ['Hello there world'], spy);
    expect(new URL(urls[0] ?? '').searchParams.get('de')).toBe('me@example.com');

    const lt = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { q: string; target: string };
      return json({ translatedText: `${body.target}:${body.q}` });
    });
    const out = await translateTexts({ provider: 'libretranslate', target: 'pt-BR', baseUrl: 'http://lt:5000/' }, ['Hello there world'], lt as unknown as FetchFn);
    expect(out.texts).toEqual(['pt:Hello there world']);
    expect(String(lt.mock.calls[0]?.[0])).toBe('http://lt:5000/translate');
  });

  it('does nothing when disabled', async () => {
    const fetchFn = fakeMyMemory();
    expect(await translateTexts({ provider: 'none', target: 'pt-BR' }, ['Hello there world'], fetchFn)).toEqual({
      texts: ['Hello there world'],
      translated: false,
    });
    expect(fetchFn.calls).toEqual([]);
  });
});

describe('translateDigest + render', () => {
  it('translates intro, features and section title but keeps install commands', async () => {
    const fetchFn = fakeMyMemory();
    const { digest, translated } = await translateDigest(
      MM,
      {
        title: 'Bun',
        intro: 'A fast all-in-one JavaScript runtime.',
        features: ['Runs TypeScript out of the box', 'Built-in test runner'],
        gettingStarted: { section: 'Quick start', steps: ['curl -fsSL https://bun.sh/install | bash', 'bun run index.ts'] },
      },
      fetchFn,
    );
    expect(translated).toBe(true);
    expect(fetchFn.calls).not.toContain('Quick start');
    expect(digest).toEqual({
      title: 'Bun',
      intro: 'PT:A fast all-in-one JavaScript runtime.',
      features: ['PT:Runs TypeScript out of the box', 'PT:Built-in test runner'],
      gettingStarted: { section: 'Início rápido', steps: ['curl -fsSL https://bun.sh/install | bash', 'bun run index.ts'] },
    });

    const result: EvaluationResult = {
      input: 'https://github.com/oven-sh/bun',
      source: { kind: 'github', url: 'https://github.com/oven-sh/bun' },
      tools: [
        {
          repo: {
            owner: 'oven-sh', name: 'bun', fullName: 'oven-sh/bun', url: 'https://github.com/oven-sh/bun',
            description: 'Incredibly fast JavaScript runtime', stars: 80000, forks: 3000, openIssues: 4000,
            language: 'Zig', topics: [], license: 'MIT', archived: false, isFork: false,
            createdAt: '2021-04-14T00:00:00Z', pushedAt: '2026-11-29T00:00:00Z',
          },
          confidence: 'high', via: 'github link', evidence: [],
          explanation: { digest, translatedBy: 'mymemory' },
          health: { score: 90, signals: {}, hypeFlags: [] },
          fit: { score: 0, matches: [] },
          verdict: { level: 'green', reasons: [] },
        },
      ],
      warnings: [],
      evaluatedAt: '2026-11-30T00:00:00Z',
      durationMs: 1,
    } as unknown as EvaluationResult;
    const text = renderText(result, 'pt-BR');
    expect(text).toContain('PT:A fast all-in-one JavaScript runtime.');
    expect(text).toContain('• PT:Built-in test runner');
    expect(text).toContain('1. curl -fsSL https://bun.sh/install | bash');
    expect(text).toContain('🌐 Trechos do README com tradução automática (mymemory)');
  });
});

describe('translateMessage (delivery step only)', () => {
  const baseResult = (explanation: Record<string, unknown>, description: string | null = 'Incredibly fast JavaScript runtime'): EvaluationResult =>
    ({
      input: 'https://github.com/oven-sh/bun',
      source: { kind: 'github', url: 'https://github.com/oven-sh/bun' },
      tools: [{ repo: { fullName: 'oven-sh/bun', description }, explanation }],
      warnings: [],
      evaluatedAt: '2026-11-30T00:00:00Z',
      durationMs: 1,
    }) as unknown as EvaluationResult;

  it('returns a translated copy and leaves the evaluation untouched', async () => {
    const fetchFn = fakeMyMemory();
    const original = baseResult({ digest: { title: 'Bun', intro: 'A fast runtime for scripts.', features: ['Fast startup time'], gettingStarted: null } });
    const snapshot = JSON.parse(JSON.stringify(original)) as unknown;
    const message = await translateMessage(original, MM, fetchFn);
    expect(original).toEqual(snapshot);
    expect(message.tools[0]?.explanation).toMatchObject({
      digest: { intro: 'PT:A fast runtime for scripts.', features: ['PT:Fast startup time'] },
      translatedBy: 'mymemory',
    });
    // The description is not shown when the README has an intro, so it is not translated.
    expect(fetchFn.calls).toEqual(['A fast runtime for scripts.', 'Fast startup time']);
  });

  it('translates the description only when it is what the message shows', async () => {
    const fetchFn = fakeMyMemory();
    const message = await translateMessage(baseResult({ digest: null }), MM, fetchFn);
    expect(message.tools[0]?.explanation).toMatchObject({ description: 'PT:Incredibly fast JavaScript runtime', translatedBy: 'mymemory' });
  });

  it('does not call the translator when the LLM summary is shown, when disabled or with no tools', async () => {
    const fetchFn = fakeMyMemory();
    const withSummary = baseResult({ digest: { title: null, intro: 'English intro text', features: [], gettingStarted: null }, summary: { what: 'Um runtime', how: 'Roda scripts' } });
    expect(await translateMessage(withSummary, MM, fetchFn)).toEqual(withSummary);
    const plain = baseResult({ digest: null });
    expect(await translateMessage(plain, { provider: 'none', target: 'pt-BR' }, fetchFn)).toBe(plain);
    const empty = { ...plain, tools: [] };
    expect(await translateMessage(empty, MM, fetchFn)).toBe(empty);
    expect(fetchFn.calls).toEqual([]);
  });

  it('translates postOverview when tools.length === 0 and renders it cleanly in pt-BR and en', async () => {
    const fetchFn = fakeMyMemory();
    const original: EvaluationResult = {
      input: 'https://www.instagram.com/reel/DhA3GAsN2dR/',
      source: { kind: 'instagram', url: 'https://www.instagram.com/reel/DhA3GAsN2dR/', author: 'eduardocavalcanti' },
      tools: [],
      postOverview: {
        summary: 'Building autonomous agents in production.',
        transcriptExcerpt: 'I will need infinite tokens for this workflow.',
      },
      warnings: [],
      evaluatedAt: '2026-11-30T00:00:00Z',
      durationMs: 1,
    };
    const snapshot = JSON.parse(JSON.stringify(original)) as unknown;
    const translated = await translateMessage(original, MM, fetchFn);
    expect(original).toEqual(snapshot);
    expect(translated.postOverview).toEqual({
      summary: 'PT:Building autonomous agents in production.',
      transcriptExcerpt: 'PT:I will need infinite tokens for this workflow.',
      translatedBy: 'mymemory',
    });

    const ptText = renderText(translated, 'pt-BR');
    expect(ptText).toContain('📝 Do que o post fala');
    expect(ptText).toContain('PT:Building autonomous agents in production.');
    expect(ptText).toContain('🎙️ Na fala do vídeo');
    expect(ptText).toContain('PT:I will need infinite tokens for this workflow.');
    expect(ptText).toContain('🌐 Resumo do post com tradução automática (mymemory)');

    const enText = renderText(original, 'en');
    expect(enText).toContain('📝 What the post is about');
    expect(enText).toContain('🎙️ In the video speech');
  });

  it('skips translating postOverview when generatedByLlm is true', async () => {
    const fetchFn = fakeMyMemory();
    const llmResult: EvaluationResult = {
      input: 'https://www.instagram.com/reel/DhA3GAsN2dR/',
      source: { kind: 'instagram', url: 'https://www.instagram.com/reel/DhA3GAsN2dR/' },
      tools: [],
      postOverview: {
        summary: 'O post apresenta um agente autônomo no WhatsApp.',
        generatedByLlm: true,
      },
      warnings: [],
      evaluatedAt: '2026-11-30T00:00:00Z',
      durationMs: 1,
    };
    expect(await translateMessage(llmResult, MM, fetchFn)).toBe(llmResult);
    expect(fetchFn.calls).toEqual([]);
  });
});
