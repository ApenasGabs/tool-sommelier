import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { evaluateUrl } from '../src/evaluate.js';
import type { GitHubClient } from '../src/github.js';
import { makeRepo, NOW } from './fixtures.js';

const github = (search: Record<string, string> = {}, readme: string | null = null): GitHubClient => ({
  getRepo: async (ref) => makeRepo({ fullName: `${ref.owner}/${ref.name}` }),
  getReadme: async () => readme,
  searchRepos: async (term) => {
    const hit = search[term];
    return hit ? [{ owner: hit.split('/')[0] ?? '', name: hit.split('/')[1] ?? '', stars: 1000 }] : [];
  },
});

const exec = (caption: string, transcript = '', ocr = '') => async (file: string, args: string[]): Promise<string> => {
  if (file === 'yt-dlp' && args.includes('--dump-json')) return JSON.stringify({ description: caption, uploader_id: 'dev' });
  if (file === 'yt-dlp') {
    await writeFile((args[args.indexOf('-o') + 1] ?? '').replace('%(ext)s', 'mp4'), 'v');
    return '';
  }
  if (file === 'ffmpeg') {
    const target = args.at(-1) ?? '';
    await writeFile(target.endsWith('.wav') ? target : target.replace('%02d', '01'), 'x');
    return '';
  }
  if (file === 'whisper-cli') {
    await writeFile(`${args[args.indexOf('-of') + 1]}.txt`, transcript);
    return '';
  }
  if (file === 'tesseract') return ocr;
  return '';
};

const REEL = 'https://www.instagram.com/reel/AbCdE123/';

describe('reels cascade', () => {
  it('uses links spoken in the video when the caption has none', async () => {
    const result = await evaluateUrl(REEL, {
      github: github(),
      exec: exec('olha isso', 'entra em github.com/acme/spoken-tool'),
      media: { whisperModel: '/m.bin' },
      now: () => NOW,
    });
    expect(result.tools[0]?.repo.fullName).toBe('acme/spoken-tool');
    expect(result.tools[0]?.via).toContain('vídeo');
  });

  it('calls the LLM only when deterministic steps fail, then marks confidence low', async () => {
    let llmCalls = 0;
    const fetchFn = async (): Promise<Response> => {
      llmCalls++;
      return Response.json({ message: { content: '{"tools":[{"name":"Bun","github":null}]}' } });
    };
    const llm = { provider: 'ollama' as const, baseUrl: 'http://o', model: 'm' };

    const withLink = await evaluateUrl(REEL, { github: github(), exec: exec('github.com/acme/x'), llm, fetchFn, now: () => NOW });
    expect(withLink.tools[0]?.confidence).toBe('high');
    expect(llmCalls).toBe(0);

    const viaLlm = await evaluateUrl(REEL, { github: github({ Bun: 'oven-sh/bun' }), exec: exec('runtime novo'), llm, fetchFn, now: () => NOW });
    expect(llmCalls).toBe(1);
    expect(viaLlm.tools[0]?.repo.fullName).toBe('oven-sh/bun');
    expect(viaLlm.tools[0]?.confidence).toBe('low');
    expect(viaLlm.tools[0]?.via).toContain('ia');
  });

  it('falls back to hashtags when the LLM is off', async () => {
    const result = await evaluateUrl(REEL, {
      github: github({ bun: 'oven-sh/bun' }, '# Bun\n\nBun is a fast JavaScript runtime, bundler, test runner and package manager built for speed.'),
      exec: exec('javascript runtime com bundler, test runner e package manager #bun'),
      now: () => NOW,
    });
    expect(result.tools[0]?.via).toContain('busca:#');
  });
});

describe('GitHub header read from the screen', () => {
  const OCR = 'NUNCA MAIS FIQUE\nSEM LIMITE NO CLAUDE\nO tashfeenahmed /\nfreellmapi\n10.1 billion tokens per month.\n87 free LLM providers.';
  const FREELLM_README = '# FreeLLMAPI\n\n10.1 billion tokens per month. 87 free LLM providers behind one OpenAI-compatible endpoint, with smart routing.';
  const readmes = (byRepo: Record<string, string>): GitHubClient => ({
    getRepo: async (ref) => makeRepo({ fullName: `${ref.owner}/${ref.name}` }),
    getReadme: async (ref) => byRepo[`${ref.owner}/${ref.name}`] ?? null,
    searchRepos: async () => [],
  });

  it('resolves "owner / repo" shown on screen when the README matches the post', async () => {
    const result = await evaluateUrl(REEL, {
      github: readmes({ 'tashfeenahmed/freellmapi': FREELLM_README }),
      exec: exec('nunca mais fique sem limite no claude', 'você ganha 10 bilhões de tokens', OCR),
      media: { whisperModel: '/m.bin' },
      now: () => NOW,
    });
    expect(result.tools.map((t) => t.repo.fullName)).toEqual(['tashfeenahmed/freellmapi']);
    expect(result.tools[0]?.confidence).toBe('high');
    expect(result.tools[0]?.via).toBe('tela → github');
  });

  it('drops the header when the repo does not exist or its README is unrelated', async () => {
    for (const byRepo of [{}, { 'tashfeenahmed/freellmapi': '# Cooking\n\nRecipes for pasta and pizza at home.' }]) {
      const result = await evaluateUrl(REEL, {
        github: readmes(byRepo),
        exec: exec('nunca mais fique sem limite no claude', '', OCR),
        media: { whisperModel: '/m.bin' },
        now: () => NOW,
      });
      expect(result.tools).toEqual([]);
    }
  });
});

describe('image/carousel OCR and postOverview fallback (GH #14)', () => {
  const imageExec = (caption: string, slidesOcr: string[], transcript = '') =>
    async (file: string, args: string[]): Promise<string> => {
      if (file === 'yt-dlp' && args.includes('--dump-json')) {
        return JSON.stringify({ description: caption, uploader_id: 'githubprojects' });
      }
      if (file === 'yt-dlp' && args.includes('--write-thumbnail')) {
        const out = args[args.indexOf('-o') + 1] ?? '';
        for (let i = 0; i < slidesOcr.length; i++) {
          await writeFile(out.replace('%(autonumber)02d.%(ext)s', String(i + 1).padStart(2, '0') + '.png'), 'png');
        }
        return '';
      }
      if (file === 'yt-dlp') {
        if (transcript) {
          await writeFile((args[args.indexOf('-o') + 1] ?? '').replace('%(ext)s', 'mp4'), 'v');
          return '';
        }
        throw new Error('No video formats found!');
      }
      if (file === 'ffmpeg') {
        const target = args.at(-1) ?? '';
        await writeFile(target.endsWith('.wav') ? target : target.replace('%02d', '01'), 'x');
        return '';
      }
      if (file === 'whisper-cli') {
        await writeFile(`${args[args.indexOf('-of') + 1]}.txt`, transcript);
        return '';
      }
      if (file === 'tesseract') {
        const match = /(\d+)\.png$/.exec(args[0] ?? '');
        const idx = match ? Number(match[1]) - 1 : 0;
        return slidesOcr[idx] ?? '';
      }
      return '';
    };

  it('identifies compact owner/repo from image carousel OCR (Clipy case)', async () => {
    const clipyReadme =
      '# Clipy\n\nClipy records terminal and Claude Code sessions cleanly and packages them as shareable clips.';
    const gh: GitHubClient = {
      getRepo: async (ref) => makeRepo({ fullName: `${ref.owner}/${ref.name}` }),
      getReadme: async (ref) => (`${ref.owner}/${ref.name}` === 'clipy-recorder/clipy' ? clipyReadme : null),
      searchRepos: async () => [],
    };
    const result = await evaluateUrl('https://www.instagram.com/p/DgYBCUeSikB/', {
      github: gh,
      exec: imageExec('Clipy records Claude Code terminal sessions cleanly.', [
        'clipy + Claude Code',
        '/plugin marketplace add clipy-recorder/clipy',
      ]),
      media: {},
      now: () => NOW,
    });
    expect(result.tools.map((t) => t.repo.fullName)).toEqual(['clipy-recorder/clipy']);
    expect(result.tools[0]?.via).toBe('imagem → github');
    expect(result.warnings.some((w) => w.includes('No video formats found'))).toBe(false);
  });

  it('identifies tool from sentence-start verb + CTA slug + carousel OCR (Happier case)', async () => {
    const happierReadme =
      '# Happier\n\nThe multi-device control room to orchestrate teams of 100+ coding agents from anywhere.';
    const gh: GitHubClient = {
      getRepo: async (ref) => makeRepo({ fullName: `${ref.owner}/${ref.name}` }),
      getReadme: async (ref) => (`${ref.owner}/${ref.name}` === 'slopus/happier' ? happierReadme : null),
      searchRepos: async (term) => (term.toLowerCase() === 'happier' ? [{ owner: 'slopus', name: 'happier', stars: 3200 }] : []),
    };
    const result = await evaluateUrl('https://www.instagram.com/p/DgfyXEVT4h7/', {
      github: gh,
      exec: imageExec('Happier lets you orchestrate coding agents from anywhere. Explore it here: osp.fyi/happier', [
        'README\nhappier — The multi-device control room to orchestrate teams of 100+ coding agents',
      ]),
      media: {},
      now: () => NOW,
    });
    expect(result.tools.map((t) => t.repo.fullName)).toEqual(['slopus/happier']);
    expect(result.tools[0]?.confidence).toBe('high');
  });

  it('builds deterministic postOverview with transcriptExcerpt when tools.length === 0 and caption is short', async () => {
    const result = await evaluateUrl(REEL, {
      github: github(),
      exec: imageExec(
        'Vou precisar de tokens infinitos #ia #dev #agentes',
        [],
        'Eu configurei um agente autônomo no WhatsApp para responder clientes e executar tarefas no servidor.',
      ),
      media: { whisperModel: '/m.bin' },
      now: () => NOW,
    });
    expect(result.tools).toEqual([]);
    expect(result.postOverview).toEqual({
      summary: 'Vou precisar de tokens infinitos',
      transcriptExcerpt: 'Eu configurei um agente autônomo no WhatsApp para responder clientes e executar tarefas no servidor.',
    });
  });

  it('falls back to readable OCR lines for postOverview on image-only posts without caption', async () => {
    const result = await evaluateUrl('https://www.instagram.com/p/ImgOnly123/', {
      github: github(),
      exec: imageExec('', ['/// ###', 'Como organizar agentes de IA em produção sem estourar custos']),
      media: {},
      now: () => NOW,
    });
    expect(result.tools).toEqual([]);
    expect(result.postOverview?.summary).toBe('Como organizar agentes de IA em produção sem estourar custos');
  });

  it('uses LLM summarizePostOverview when LLM is enabled and tools.length === 0', async () => {
    const fetchFn = async (): Promise<Response> =>
      Response.json({
        message: {
          content: JSON.stringify({
            tools: [],
          }),
        },
      });
    let call = 0;
    const llmFetch = async (): Promise<Response> => {
      call++;
      if (call === 1) return Response.json({ message: { content: '{"tools":[]}' } });
      return Response.json({ message: { content: '{"summary":"O post mostra um fluxo de automação no WhatsApp com alto consumo de tokens."}' } });
    };
    const result = await evaluateUrl(REEL, {
      github: github(),
      exec: exec('Vou precisar de tokens infinitos'),
      llm: { provider: 'ollama', baseUrl: 'http://o', model: 'm' },
      fetchFn: llmFetch,
      now: () => NOW,
    });
    expect(result.tools).toEqual([]);
    expect(result.postOverview).toEqual({
      summary: 'O post mostra um fluxo de automação no WhatsApp com alto consumo de tokens.',
      generatedByLlm: true,
    });
    void fetchFn;
  });
});
