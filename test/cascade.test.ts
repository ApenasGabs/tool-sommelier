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

const exec = (caption: string, transcript = '') => async (file: string, args: string[]): Promise<string> => {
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
