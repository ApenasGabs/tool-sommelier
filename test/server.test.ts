import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitHubClient } from '../src/github.js';
import { createSommelierServer } from '../src/server.js';
import { verifySignature } from '../src/webhook.js';
import { makeRepo, NOW } from './fixtures.js';

const github: GitHubClient = {
  getRepo: async (ref) => makeRepo({ fullName: `${ref.owner}/${ref.name}` }),
  getReadme: async () => null,
  searchRepos: async () => [],
};

const servers: Server[] = [];
const listen = async (server: Server): Promise<string> => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

const makeApi = () =>
  createSommelierServer({
    apiToken: 'tok',
    webhookSecret: 'whsec',
    callbackAllowlist: ['127.0.0.1'],
    concurrency: 1,
    locale: 'pt-BR',
    showVerdict: false,
    deps: { github, now: () => NOW },
  });

const auth = { Authorization: 'Bearer tok', 'Content-Type': 'application/json' };

describe('HTTP API', () => {
  it('requires the token except on /health', async () => {
    const base = await listen(makeApi());
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/evaluations`, { method: 'POST', body: '{}' })).status).toBe(401);
  });

  it('validates input', async () => {
    const base = await listen(makeApi());
    const badScheme = await fetch(`${base}/evaluations`, { method: 'POST', headers: auth, body: JSON.stringify({ url: 'ftp://example.com' }) });
    expect(badScheme.status).toBe(422);
    const badSsrfTarget = await fetch(`${base}/evaluations`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ url: 'http://127.0.0.1:8080/admin' }),
    });
    expect(badSsrfTarget.status).toBe(422);
    const ssrf = await fetch(`${base}/evaluations`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ url: 'https://github.com/a/b', callbackUrl: 'http://10.0.0.1/x' }),
    });
    expect(ssrf.status).toBe(422);
  });

  it('supports polling and signed webhook delivery', async () => {
    let received: { body: string; signature?: string } | undefined;
    const gotCallback = new Promise<void>((resolve) => {
      const receiver = createServer((req, res) => {
        let body = '';
        req.on('data', (c: Buffer) => (body += c.toString()));
        req.on('end', () => {
          received = { body, signature: req.headers['x-sommelier-signature'] as string | undefined };
          res.end('ok');
          resolve();
        });
      });
      void listen(receiver).then((cbBase) => {
        callbackBase = cbBase;
        resolveReady();
      });
    });
    let callbackBase = '';
    let resolveReady: () => void = () => undefined;
    await new Promise<void>((r) => (resolveReady = r));

    const base = await listen(makeApi());
    const created = await fetch(`${base}/evaluations`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ url: 'https://github.com/acme/fast-tool', callbackUrl: `${callbackBase}/cb`, metadata: { chatId: 'g1' } }),
    });
    expect(created.status).toBe(202);
    const { id } = (await created.json()) as { id: string };

    await gotCallback;
    const polled = (await (await fetch(`${base}/evaluations/${id}`, { headers: auth })).json()) as { status: string; text: string };
    expect(polled.status).toBe('done');
    expect(polled.text).toContain('acme/fast-tool');

    expect(received && verifySignature(received.body, received.signature, 'whsec')).toBe(true);
    const payload = JSON.parse(received?.body ?? '{}') as { metadata: { chatId: string }; status: string };
    expect(payload.metadata.chatId).toBe('g1');
    expect(payload.status).toBe('done');
  });
});

describe('translation at delivery', () => {
  it('translates only the outgoing text; the JSON result keeps the original language', async () => {
    const translator = (async (url: string | URL | Request) => {
      const q = new URL(String(url)).searchParams.get('q') ?? '';
      return new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText: `PT:${q}` } }), { status: 200 });
    }) as typeof fetch;
    const base = await listen(
      createSommelierServer({
        apiToken: 'tok',
        callbackAllowlist: [],
        concurrency: 1,
        locale: 'pt-BR',
        showVerdict: false,
        translate: { provider: 'mymemory', target: 'pt-BR' },
        deps: { github, fetchFn: translator, now: () => NOW },
      }),
    );
    const created = (await (await fetch(`${base}/evaluations`, { method: 'POST', headers: auth, body: JSON.stringify({ url: 'https://github.com/acme/translated-tool' }) })).json()) as { id: string };
    let job: { status: string; text?: string; result?: { tools: { repo: { description: string }; explanation: { description?: string } }[] } } = { status: 'queued' };
    for (let i = 0; i < 50 && job.status !== 'done' && job.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      job = (await (await fetch(`${base}/evaluations/${created.id}`, { headers: auth })).json()) as typeof job;
    }
    expect(job.status).toBe('done');
    const description = job.result?.tools[0]?.repo.description ?? '';
    expect(description).not.toMatch(/^PT:/);
    expect(job.result?.tools[0]?.explanation.description).toBeUndefined();
    expect(job.text).toContain(`PT:${description}`);
  });
});
