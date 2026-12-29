import { describe, expect, it } from 'vitest';
import { evaluateUrl } from '../src/evaluate.js';
import { browserPageOptionsFromEnv, extractBrowserPage, isPublicHttpUrl, validatePublicHttpUrl } from '../src/extract/browserPage.js';
import type { GitHubClient } from '../src/github.js';
import type { FetchFn } from '../src/types.js';
import { makeRepo, NOW } from './fixtures.js';

const WORKER_URL = 'https://browser-worker.example.org';

const githubClient = (
  readmes: Record<string, string | null> = {},
  search: Record<string, { owner: string; name: string; stars: number }[]> = {},
): GitHubClient & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    getRepo: async (ref) => {
      calls.push(`getRepo:${ref.owner}/${ref.name}`);
      return makeRepo({ fullName: `${ref.owner}/${ref.name}`, url: `https://github.com/${ref.owner}/${ref.name}` });
    },
    getReadme: async (ref) => {
      calls.push(`getReadme:${ref.owner}/${ref.name}`);
      return readmes[`${ref.owner}/${ref.name}`] ?? null;
    },
    searchRepos: async (term) => {
      calls.push(`search:${term}`);
      return search[term.toLowerCase()] ?? [];
    },
  };
};

const noFetch: FetchFn = async (url) => {
  throw new Error(`unexpected fetch call to ${url}`);
};

describe('validatePublicHttpUrl / SSRF protection', () => {
  it('allows public HTTP(S) URLs including github.io SPAs', () => {
    expect(isPublicHttpUrl('https://cool-tool.dev/')).toBe(true);
    expect(isPublicHttpUrl('http://acme.github.io/docs')).toBe(true);
    expect(isPublicHttpUrl('https://8.8.8.8/path')).toBe(true);
  });

  it('blocks localhost, RFC1918, link-local, loopback, IPv6 internal, .local and non-HTTP(S) schemes', () => {
    const blocked = [
      'http://localhost:3000',
      'http://sub.localhost/test',
      'http://127.0.0.1:8080/admin',
      'http://0x7f000001/',
      'http://2130706433/',
      'http://10.0.0.1/internal',
      'http://172.16.0.10/',
      'http://172.31.255.1/',
      'http://192.168.1.5/',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.0.1/',
      'http://0.0.0.0/',
      'http://[::1]:8080/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:192.168.1.1]/',
      'http://[fc00::1]/',
      'http://[fe80::1]/',
      'http://dell-server.local:3000',
      'http://worker.internal/extract-page',
      'http://redis:6379/',
      'ftp://example.com/file',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user:secret@example.com/',
    ];
    for (const url of blocked) {
      expect(validatePublicHttpUrl(url).ok, `expected ${url} to be blocked`).toBe(false);
    }
  });
});

describe('extractBrowserPage (Tier-3)', () => {
  it('disables cleanly without calling fetch when BROWSER_USE_WORKER_URL is empty', async () => {
    const prev = process.env.BROWSER_USE_WORKER_URL;
    delete process.env.BROWSER_USE_WORKER_URL;
    try {
      const envOpts = browserPageOptionsFromEnv();
      expect(envOpts.workerUrl).toBe('');
      const res = await extractBrowserPage('https://spa-tool.dev', envOpts, noFetch);
      expect(res.ok).toBe(false);
      expect(res.skippedReason).toBe('disabled');
      expect(res.warning).toContain('BROWSER_USE_WORKER_URL');
    } finally {
      if (prev !== undefined) process.env.BROWSER_USE_WORKER_URL = prev;
    }
  });

  it('blocks SSRF targets before calling the worker', async () => {
    const res = await extractBrowserPage('http://192.168.1.20:3000/secret', { workerUrl: WORKER_URL }, noFetch);
    expect(res.ok).toBe(false);
    expect(res.skippedReason).toBe('ssrf');
    expect(res.warning).toContain('SSRF');
  });

  it('respects blocked_hint and stops without bypass attempts', async () => {
    const fetchFn: FetchFn = async () =>
      Response.json({
        ok: true,
        url: 'https://protected.example.com/',
        final_url: 'https://protected.example.com/',
        title: 'Just a moment...',
        html: '<html></html>',
        text: 'Verify you are human',
        links: [{ href: 'https://github.com/should/not-extract', text: 'GitHub' }],
        blocked_hint: 'cloudflare_challenge',
      });
    const res = await extractBrowserPage('https://protected.example.com/', { workerUrl: WORKER_URL }, fetchFn);
    expect(res.ok).toBe(false);
    expect(res.skippedReason).toBe('blocked');
    expect(res.blockedHint).toBe('cloudflare_challenge');
    expect(res.warning).toContain('cloudflare_challenge');
  });

  it('handles HTTP errors and timeouts gracefully without throwing', async () => {
    const httpErrFetch: FetchFn = async () => new Response('bad gateway', { status: 502 });
    const httpRes = await extractBrowserPage('https://spa.example.com', { workerUrl: WORKER_URL }, httpErrFetch);
    expect(httpRes.ok).toBe(false);
    expect(httpRes.skippedReason).toBe('http-error');
    expect(httpRes.warning).toContain('502');

    const timeoutFetch: FetchFn = async (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')));
      });
    const timeoutRes = await extractBrowserPage('https://slow.example.com', { workerUrl: WORKER_URL, timeoutMs: 100 }, timeoutFetch);
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.skippedReason).toBe('error');
    expect(timeoutRes.warning).toContain('inacessível');
  });
});

describe('evaluateUrl Tier-3 integration', () => {
  it('records a warning when disabled without env on a landing page URL', async () => {
    const prev = process.env.BROWSER_USE_WORKER_URL;
    delete process.env.BROWSER_USE_WORKER_URL;
    try {
      const result = await evaluateUrl('https://spa-tool.example.com', {
        github: githubClient(),
        fetchFn: noFetch,
        now: () => NOW,
      });
      expect(result.source).toEqual({ kind: 'web', url: 'https://spa-tool.example.com/' });
      expect(result.tools).toEqual([]);
      expect(result.warnings.some((w) => w.includes('BROWSER_USE_WORKER_URL'))).toBe(true);
    } finally {
      if (prev !== undefined) process.env.BROWSER_USE_WORKER_URL = prev;
    }
  });

  it('blocks SSRF URLs in evaluateUrl without calling worker', async () => {
    const result = await evaluateUrl('http://127.0.0.1:9090/metrics', {
      github: githubClient(),
      browserPage: { workerUrl: WORKER_URL },
      fetchFn: noFetch,
      now: () => NOW,
    });
    expect(result.tools).toEqual([]);
    expect(result.warnings.some((w) => w.includes('SSRF'))).toBe(true);
  });

  it('does NOT call browser-use-worker when Layer 1 already resolved a GitHub repo', async () => {
    let workerCalls = 0;
    const fetchFn: FetchFn = async () => {
      workerCalls++;
      throw new Error('worker must not be called');
    };

    const directResult = await evaluateUrl('https://github.com/acme/fast-tool', {
      github: githubClient(),
      browserPage: { workerUrl: WORKER_URL },
      fetchFn,
      now: () => NOW,
    });
    expect(directResult.tools[0]?.repo.fullName).toBe('acme/fast-tool');
    expect(workerCalls).toBe(0);

    const reelResult = await evaluateUrl('https://www.instagram.com/reel/AbCdE123/', {
      github: githubClient(),
      browserPage: { workerUrl: WORKER_URL },
      fetchFn,
      exec: async (_file, args) => {
        if (args.includes('--dump-json')) {
          return JSON.stringify({
            description: 'Repo oficial github.com/acme/fast-tool e site https://fast-tool.example.com',
            uploader_id: 'devguy',
          });
        }
        throw new Error('should not download video');
      },
      now: () => NOW,
    });
    expect(reelResult.tools[0]?.repo.fullName).toBe('acme/fast-tool');
    expect(workerCalls).toBe(0);
  });

  it('extracts GitHub repo from links rendered by browser-use-worker without LLM', async () => {
    let requestBody: Record<string, unknown> | undefined;
    const fetchFn: FetchFn = async (url, init) => {
      expect(url).toBe(`${WORKER_URL}/extract-page`);
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({
        ok: true,
        url: 'https://cool-spa.example.com/',
        final_url: 'https://cool-spa.example.com/',
        title: 'CoolSPA - Dev Tool',
        html: '<div>...</div>',
        text: 'CoolSPA lets you ship faster.',
        links: [{ href: 'https://github.com/acme/cool-spa', text: 'View on GitHub' }],
        blocked_hint: null,
      });
    };

    const result = await evaluateUrl('https://cool-spa.example.com', {
      github: githubClient({ 'acme/cool-spa': '# CoolSPA\n\nShip faster.' }),
      browserPage: { workerUrl: WORKER_URL },
      fetchFn,
      now: () => NOW,
    });

    expect(requestBody).toEqual({
      url: 'https://cool-spa.example.com/',
      timeout_ms: 20000,
      max_html_chars: 250000,
      max_text_chars: 50000,
      max_links: 100,
    });
    expect(result.source.kind).toBe('web');
    expect(result.tools).toHaveLength(1);
    expect(result.tools[0]?.repo.fullName).toBe('acme/cool-spa');
    expect(result.tools[0]?.confidence).toBe('high');
    expect(result.tools[0]?.via).toBe('site → github link');
  });

  it('extracts GitHub repo from rendered text or deterministic name candidates when links have no GitHub URL', async () => {
    const fetchFromText: FetchFn = async () =>
      Response.json({
        ok: true,
        url: 'https://text-spa.example.com/',
        final_url: 'https://text-spa.example.com/',
        title: 'TextSPA',
        html: '',
        text: 'Install via git clone https://github.com/acme/text-spa',
        links: [],
        blocked_hint: null,
      });
    const textResult = await evaluateUrl('https://text-spa.example.com', {
      github: githubClient(),
      browserPage: { workerUrl: WORKER_URL },
      fetchFn: fetchFromText,
      now: () => NOW,
    });
    expect(textResult.tools[0]?.repo.fullName).toBe('acme/text-spa');

    const fetchByName: FetchFn = async () =>
      Response.json({
        ok: true,
        url: 'https://mailflare.example.com/',
        final_url: 'https://mailflare.example.com/',
        title: 'Mailflare — Self-hosted workspace',
        html: '',
        text: 'Mailflare lets you run custom domain email, calendar, drive and booking on Cloudflare.',
        links: [{ href: 'https://mailflare.example.com/docs', text: 'Documentation' }],
        blocked_hint: null,
      });
    const nameResult = await evaluateUrl('https://mailflare.example.com', {
      github: githubClient(
        {
          'hieunc229/mailflare':
            '# Mailflare\n\nSelf-hosted alternative to workspace with custom domain email, calendar, drive and booking on Cloudflare.',
        },
        { mailflare: [{ owner: 'hieunc229', name: 'mailflare', stars: 8078 }] },
      ),
      browserPage: { workerUrl: WORKER_URL },
      fetchFn: fetchByName,
      now: () => NOW,
    });
    expect(nameResult.tools[0]?.repo.fullName).toBe('hieunc229/mailflare');
    expect(nameResult.tools[0]?.confidence).toBe('high');
  });

  it('uses Tier-3 fallback inside a Reel when Layer 1 and 2 find no repo and caption has a landing page URL', async () => {
    const fetchFn: FetchFn = async (url) => {
      if (url === `${WORKER_URL}/extract-page`) {
        return Response.json({
          ok: true,
          url: 'https://mystery-tool.example.com/',
          final_url: 'https://mystery-tool.example.com/',
          title: 'Mystery Tool',
          html: '',
          text: 'Open source on GitHub',
          links: [{ href: 'https://github.com/acme/mystery-tool', text: 'GitHub' }],
          blocked_hint: null,
        });
      }
      throw new Error(`unexpected ${url}`);
    };

    const result = await evaluateUrl('https://www.instagram.com/reel/AbCdE123/', {
      github: githubClient(),
      browserPage: { workerUrl: WORKER_URL },
      fetchFn,
      exec: async (_file, args) => {
        if (args.includes('--dump-json')) {
          return JSON.stringify({ description: 'Confere isso: https://mystery-tool.example.com', uploader_id: 'devguy' });
        }
        throw new Error('no video');
      },
      now: () => NOW,
    });
    expect(result.tools[0]?.repo.fullName).toBe('acme/mystery-tool');
    expect(result.tools[0]?.via).toBe('site → github link');
  });

  it('stops on blocked_hint without invoking LLM and records warning', async () => {
    let llmCalls = 0;
    const fetchFn: FetchFn = async (url) => {
      if (url === `${WORKER_URL}/extract-page`) {
        return Response.json({
          ok: false,
          url: 'https://walled.example.com/',
          final_url: 'https://walled.example.com/',
          title: 'Attention Required!',
          html: '',
          text: 'Please complete CAPTCHA',
          links: [],
          blocked_hint: 'recaptcha',
        });
      }
      llmCalls++;
      return Response.json({});
    };

    const result = await evaluateUrl('https://walled.example.com', {
      github: githubClient(),
      browserPage: { workerUrl: WORKER_URL },
      llm: { provider: 'ollama', baseUrl: 'http://o', model: 'm' },
      fetchFn,
      now: () => NOW,
    });
    expect(result.tools).toEqual([]);
    expect(result.warnings.some((w) => w.includes('recaptcha'))).toBe(true);
    expect(llmCalls).toBe(0);
  });
});
