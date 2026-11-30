import { describe, expect, it } from 'vitest';
import { detectLinks, extractHashtagHints } from '../src/detect.js';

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
