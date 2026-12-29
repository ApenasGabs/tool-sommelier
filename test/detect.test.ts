import { describe, expect, it } from 'vitest';
import { detectLinks, detectOcrRepoRefs, detectRepoHeaders, detectWebUrls, extractHashtagHints } from '../src/detect.js';

describe('detectLinks', () => {
  it('detects github, instagram, npm and pypi links and dedupes', () => {
    const text = `olha github.com/acme/tool.git e https://github.com/acme/tool
      https://www.instagram.com/reel/C1a2B3c4D5/?igsh=x
      https://www.npmjs.com/package/@scope/pkg e https://pypi.org/project/httpx/`;
    expect(detectLinks(text).map((l) => `${l.kind}:${l.id}`)).toEqual([
      'github:acme/tool',
      'instagram:C1a2B3c4D5',
      'npm:@scope/pkg',
      'pypi:httpx',
    ]);
  });

  it('ignores reserved github paths and unrelated urls', () => {
    expect(detectLinks('https://github.com/topics/react https://example.com/a/b')).toEqual([]);
  });

  it('normalizes instagram post urls with username prefix', () => {
    expect(detectLinks('https://instagram.com/someone/reel/AbCdE123/')[0]?.url).toBe('https://www.instagram.com/reel/AbCdE123/');
  });
});

describe('extractHashtagHints', () => {
  it('keeps specific hashtags and drops generic ones', () => {
    expect(extractHashtagHints('#programacao #dev #supabase #Bun #ia')).toEqual(['supabase', 'bun']);
  });
});

describe('detectRepoHeaders', () => {
  it('finds GitHub "owner / repo" headers, including a line break between the parts', () => {
    expect(detectRepoHeaders('O tashfeenahmed /\nfreellmapi\n10.1 billion tokens')).toEqual([{ owner: 'tashfeenahmed', name: 'freellmapi' }]);
    expect(detectRepoHeaders('HKUDS / CLI-Anything')).toEqual([{ owner: 'HKUDS', name: 'CLI-Anything' }]);
  });

  it('ignores dates, units, fractions and plain a/b without spaces', () => {
    expect(detectRepoHeaders('10 / 12 às 20h, 120 km / h, 50/60, and / or, input/output')).toEqual([]);
  });
});

describe('detectOcrRepoRefs', () => {
  it('detects compact owner/repo in OCR while ignoring URLs and common word pairs', () => {
    const text = '/plugin marketplace add clipy-recorder/clipy\nExplore it here: https://osp.fyi/happier\ninput/output';
    expect(detectOcrRepoRefs(text)).toEqual([{ owner: 'clipy-recorder', name: 'clipy' }]);
  });
});

describe('detectWebUrls', () => {
  it('extracts external HTTP(S) URLs while excluding GitHub, npm, PyPI and Instagram', () => {
    const text =
      'Veja https://cool-tool.dev/docs, https://acme.github.io/site/ e https://github.com/acme/tool ' +
      'https://www.npmjs.com/package/zod https://pypi.org/project/httpx/ https://www.instagram.com/reel/AbC123/';
    expect(detectWebUrls(text)).toEqual(['https://cool-tool.dev/docs', 'https://acme.github.io/site/']);
  });
});
