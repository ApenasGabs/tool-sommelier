import { describe, expect, it } from 'vitest';
import { evaluateUrl, UnsupportedInputError } from '../src/evaluate.js';
import type { GitHubClient } from '../src/github.js';
import type { RepoRef } from '../src/types.js';
import { makeRepo, NOW } from './fixtures.js';

const fakeGithub = (searchResult: { owner: string; name: string; stars: number }[] = [], readme: string | null = null): GitHubClient & { fetched: string[] } => {
  const fetched: string[] = [];
  return {
    fetched,
    getRepo: async (ref: RepoRef) => {
      fetched.push(`${ref.owner}/${ref.name}`);
      return makeRepo({ fullName: `${ref.owner}/${ref.name}`, url: `https://github.com/${ref.owner}/${ref.name}` });
    },
    getReadme: async () => readme,
    searchRepos: async () => searchResult,
  };
};

const reelExec = (caption: string) => async (_file: string, args: string[]): Promise<string> => {
  expect(args.at(-2)).toBe('--');
  return JSON.stringify({ description: caption, uploader_id: 'devguy', webpage_url: args.at(-1) });
};

const noFetch = async (): Promise<Response> => {
  throw new Error('network disabled in tests');
};

describe('evaluateUrl', () => {
  it('evaluates a direct github link without AI', async () => {
    const github = fakeGithub();
    const result = await evaluateUrl('https://github.com/acme/fast-tool', { github, fetchFn: noFetch, now: () => NOW });
    expect(result.tools).toHaveLength(1);
    expect(result.tools[0]?.confidence).toBe('high');
    expect(result.tools[0]?.verdict.level).toBe('green');
  });

  it('extracts repos from a reel caption (direct links + npm)', async () => {
    const github = fakeGithub();
    const fetchFn = async (url: string): Promise<Response> => {
      if (url.startsWith('https://registry.npmjs.org/')) {
        return Response.json({ repository: { url: 'git+https://github.com/zod/zod.git' } });
      }
      throw new Error(`unexpected ${url}`);
    };
    const caption = 'Duas libs top: github.com/acme/fast-tool e https://www.npmjs.com/package/zod #dev';
    const result = await evaluateUrl('https://www.instagram.com/reel/AbCdE123/', {
      github,
      fetchFn,
      exec: reelExec(caption),
      now: () => NOW,
    });
    expect(result.source.author).toBe('devguy');
    expect(github.fetched).toEqual(['acme/fast-tool', 'zod/zod']);
    expect(result.tools.every((t) => t.confidence === 'high')).toBe(true);
  });

  it('falls back to hashtag search with low confidence when the README matches the post', async () => {
    const github = fakeGithub([{ owner: 'oven-sh', name: 'bun', stars: 80000 }], '# Bun\n\nBun is a fast JavaScript runtime, bundler, test runner and package manager built for speed.');
    const result = await evaluateUrl('https://www.instagram.com/reel/AbCdE123/', {
      github,
      fetchFn: noFetch,
      exec: reelExec('javascript runtime absurdo: bundler, test runner e package manager num só #bun #programacao'),
      now: () => NOW,
    });
    expect(result.tools[0]?.repo.fullName).toBe('oven-sh/bun');
    expect(result.tools[0]?.confidence).toBe('low');
    expect(result.tools[0]?.evidence.join(' ')).toContain('README bate com o post');
  });

  it('drops a hashtag guess whose README has nothing to do with the post (e.g. #nocode)', async () => {
    const github = fakeGithub([{ owner: 'kelseyhightower', name: 'nocode', stars: 60000 }], 'No code is the best way to write secure and reliable applications.');
    const result = await evaluateUrl('https://www.instagram.com/reel/AbCdE123/', {
      github,
      fetchFn: noFetch,
      exec: reelExec('deixa o assistente controlar qualquer software do computador #nocode #automacao'),
      now: () => NOW,
    });
    expect(result.tools).toEqual([]);
    expect(result.warnings.join(' ')).toContain('não achei');
  });

  it('warns when the caption has nothing useful', async () => {
    const result = await evaluateUrl('https://www.instagram.com/reel/AbCdE123/', {
      github: fakeGithub(),
      fetchFn: noFetch,
      exec: reelExec('olha que legal #dev'),
      now: () => NOW,
    });
    expect(result.tools).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('rejects unsupported urls', async () => {
    await expect(evaluateUrl('ftp://example.com', { github: fakeGithub() })).rejects.toBeInstanceOf(UnsupportedInputError);
    await expect(evaluateUrl('https://github.com/topics/react', { github: fakeGithub() })).rejects.toBeInstanceOf(UnsupportedInputError);
  });
});
