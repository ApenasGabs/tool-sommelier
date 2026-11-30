import { describe, expect, it } from 'vitest';
import { evaluateUrl } from '../src/evaluate.js';
import type { GitHubClient } from '../src/github.js';
import { renderText } from '../src/render.js';
import { makeRepo, NOW } from './fixtures.js';

const READMES: Record<string, string> = {
  'hieunc229/mailflare': `# Mailflare\n\nA self-hosted alternative to Google Workspace: custom domain email, calendar, Drive, booking and built-in AI agents on Cloudflare.\n\n## Features\n- Email on your domain\n- Calendar and booking\n- Drive to store and share files\n`,
  'Curetix/mailflare': `# Mailflare\n\nMailflare turns Cloudflare Email Routing into your own email alias service, similar to SimpleLogin or addy.io.\n`,
};

const github = (): GitHubClient & { readmeCalls: string[] } => {
  const readmeCalls: string[] = [];
  return {
    readmeCalls,
    getRepo: async (ref) => makeRepo({ fullName: `${ref.owner}/${ref.name}`, url: `https://github.com/${ref.owner}/${ref.name}` }),
    getReadme: async (ref) => {
      readmeCalls.push(`${ref.owner}/${ref.name}`);
      return READMES[`${ref.owner}/${ref.name}`] ?? null;
    },
    searchRepos: async (term) =>
      term.toLowerCase() === 'mailflare'
        ? [
            { owner: 'hieunc229', name: 'mailflare-macos', stars: 134 },
            { owner: 'Curetix', name: 'mailflare', stars: 118 },
            { owner: 'hieunc229', name: 'mailflare', stars: 8078 },
          ]
        : [],
  };
};

let mediaDownloads = 0;
const exec = (caption: string) => async (file: string, args: string[]): Promise<string> => {
  if (file === 'yt-dlp' && args.includes('--dump-json')) return JSON.stringify({ description: caption, channel: 'fabianocarvalhojr' });
  mediaDownloads++;
  throw new Error('should not download the video');
};

const CAPTION =
  'Cansou de pagar o Google Workspace? Esse repositório cria e-mail no seu domínio com calendar, drive e booking, tudo na sua Cloudflare. ' +
  'Comenta que eu te mando o link do Mailflare.';

describe('identify by name', () => {
  it('picks the homonym whose README matches the post, without downloading the video', async () => {
    const gh = github();
    const result = await evaluateUrl('https://www.instagram.com/reel/DfzpBHQmSPF/', {
      github: gh,
      exec: exec(CAPTION),
      media: { whisperModel: '/m.bin' },
      now: () => NOW,
    });
    expect(result.tools).toHaveLength(1);
    const tool = result.tools[0];
    expect(tool?.repo.fullName).toBe('hieunc229/mailflare');
    expect(tool?.confidence).toBe('high');
    expect(tool?.evidence.join(' ')).toContain('link do Mailflare');
    expect(tool?.explanation.digest?.intro).toContain('self-hosted alternative to Google Workspace');
    expect(mediaDownloads).toBe(0);
    expect(gh.readmeCalls.filter((c) => c === 'hieunc229/mailflare')).toHaveLength(1);
  });

  it('renders what it is, features, link and hides the verdict by default', async () => {
    const result = await evaluateUrl('https://github.com/hieunc229/mailflare', { github: github(), now: () => NOW });
    const text = renderText(result);
    expect(text).toContain('*Mailflare* (hieunc229/mailflare)');
    expect(text).toContain('🔗 https://github.com/hieunc229/mailflare');
    expect(text).toContain('📝 O que é');
    expect(text).toContain('• Calendar and booking');
    expect(text).not.toContain('Vale testar');
    expect(renderText(result, 'pt-BR', { showVerdict: true })).toContain('🟢 Vale testar');
  });

  it('uses the optional LLM summary when enabled', async () => {
    const fetchFn = async (): Promise<Response> =>
      Response.json({ message: { content: '{"what":"Alternativa ao Google Workspace.","how":"Você faz deploy na Cloudflare."}' } });
    const result = await evaluateUrl('https://github.com/hieunc229/mailflare', {
      github: github(),
      fetchFn,
      llm: { provider: 'ollama', baseUrl: 'http://o', model: 'm' },
      now: () => NOW,
    });
    expect(result.tools[0]?.explanation.summary?.what).toBe('Alternativa ao Google Workspace.');
    expect(renderText(result)).toContain('⚙️ Como funciona\nVocê faz deploy na Cloudflare.');
  });
});

describe('name hit selection', () => {
  const ghWith = (readmes: Record<string, string | null>, repos: Record<string, { owner: string; name: string; stars: number }[]>): GitHubClient => ({
    getRepo: async (ref) => makeRepo({ fullName: `${ref.owner}/${ref.name}` }),
    getReadme: async (ref) => readmes[`${ref.owner}/${ref.name}`] ?? null,
    searchRepos: async (term) => repos[term.toLowerCase()] ?? [],
  });

  const caption = (text: string) => async (file: string, args: string[]): Promise<string> => {
    if (args.includes('--dump-json')) return JSON.stringify({ description: text, channel: 'someone' });
    throw new Error('no video in this test');
  };

  it('drops components mentioned inside a confirmed tool README', async () => {
    const mailflareReadme = `${READMES['hieunc229/mailflare']}\nSend mail with Resend or Amazon SES.`;
    const gh = ghWith(
      { 'hieunc229/mailflare': mailflareReadme, 'resend/resend': 'Resend is the email API for developers: calendar drive booking google workspace cloudflare domain' },
      { mailflare: [{ owner: 'hieunc229', name: 'mailflare', stars: 8078 }], resend: [{ owner: 'resend', name: 'resend', stars: 500 }] },
    );
    const result = await evaluateUrl('https://www.instagram.com/reel/AbCdE123/', {
      github: gh,
      exec: caption(`${CAPTION} Envio pelo Resend, conhece o Resend? Google Workspace, calendar, drive, booking, domínio Cloudflare.`),
      now: () => NOW,
    });
    expect(result.tools.map((t) => t.repo.fullName)).toEqual(['hieunc229/mailflare']);
  });

  it('without READMEs returns at most one strongly cited guess', async () => {
    const gh = ghWith(
      {},
      {
        mailflare: [{ owner: 'hieunc229', name: 'mailflare', stars: 8078 }],
        hub: [{ owner: 'mislav', name: 'hub', stars: 22000 }],
      },
    );
    const result = await evaluateUrl('https://www.instagram.com/reel/AbCdE123/', {
      github: gh,
      exec: caption('Achei no Vith Hub um projeto. Te mando o link do Mailflare no direct.'),
      now: () => NOW,
    });
    expect(result.tools.map((t) => t.repo.fullName)).toEqual(['hieunc229/mailflare']);
    expect(result.tools[0]?.confidence).toBe('low');
  });
});
