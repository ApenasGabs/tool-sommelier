import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  appendDevpediaFooter,
  createAppJwt,
  createDevpediaSync,
  findExistingIssue,
  formatDevpediaIssueBody,
  inferCategory,
  inferTags,
} from '../src/devpedia.js';
import type { EvaluationResult, ToolEvaluation } from '../src/types.js';

const { privateKey: TEST_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
});

const makeTool = (overrides: Partial<ToolEvaluation> = {}): ToolEvaluation => ({
  repo: {
    fullName: 'modelcontextprotocol/servers',
    url: 'https://github.com/modelcontextprotocol/servers',
    description: 'Model Context Protocol servers for AI agents (self-hosted via docker-compose)',
    homepage: 'https://modelcontextprotocol.io',
    language: 'TypeScript',
    topics: ['mcp-server', 'self-hosted', 'docker'],
    stars: 12000,
    forks: 800,
    openIssues: 42,
    license: 'MIT',
    archived: false,
    isFork: false,
    createdAt: '2024-11-01T00:00:00Z',
    pushedAt: '2026-12-10T00:00:00Z',
    latestReleaseAt: '2026-12-01T00:00:00Z',
    contributors: 55,
  },
  confidence: 'high',
  via: 'github-url',
  evidence: ['direct link'],
  explanation: {
    digest: {
      title: 'MCP Servers',
      intro: 'Reference MCP servers for connecting AI agents to tools.',
      features: ['Supports Docker and local execution'],
      gettingStarted: null,
    },
  },
  health: { score: 94, signals: [], hypeFlags: [], abandoned: false },
  fit: {
    level: 'high',
    matches: [{ project: 'SECRET_PRIVATE_PROJECT', reasons: ['uses typescript'], score: 90 }],
    interests: ['mcp'],
  },
  verdict: { level: 'green', reasons: ['Ativo e saudável'] },
  ...overrides,
});

const makeResult = (tools: ToolEvaluation[]): EvaluationResult => ({
  input: 'https://github.com/modelcontextprotocol/servers',
  source: { kind: 'github', url: 'https://github.com/modelcontextprotocol/servers' },
  tools,
  warnings: [],
  evaluatedAt: '2026-12-18T12:00:00Z',
  durationMs: 250,
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('devpedia integration', () => {
  it('generates a valid 3-part RS256 JWT for the GitHub App', () => {
    const jwt = createAppJwt('6291782', TEST_PEM, 1700000000);
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    expect(payload.iss).toBe('6291782');
    expect(payload.exp).toBe(1700000540);
  });

  it('infers MCP category, open-source/self-hosted/docker/mcp-server tags, and never leaks private fit data', () => {
    const tool = makeTool();
    expect(inferCategory(tool)).toBe('MCP & Servidores de Agentes');
    const tags = inferTags(tool);
    expect(tags).toContain('open-source');
    expect(tags).toContain('self-hosted');
    expect(tags).toContain('docker');
    expect(tags).toContain('mcp-server');

    const body = formatDevpediaIssueBody(tool);
    expect(body).toContain('### Link principal');
    expect(body).toContain('https://github.com/modelcontextprotocol/servers');
    expect(body).not.toContain('SECRET_PRIVATE_PROJECT');
  });

  it('deduplicates existing issues by owner/repo, URL, or slug', () => {
    const tool = makeTool();
    expect(
      findExistingIssue(
        [{ number: 5, title: 'Outro Nome', body: 'Link: https://github.com/modelcontextprotocol/servers', html_url: 'https://github.com/ApenasGabs/devpedia/issues/5' }],
        tool,
      )?.number,
    ).toBe(5);
    expect(
      findExistingIssue(
        [{ number: 6, title: 'Servers', body: 'sem link', html_url: 'https://github.com/ApenasGabs/devpedia/issues/6' }],
        tool,
      )?.number,
    ).toBe(6);
  });

  it('creates a new issue when tool is not yet in DevPedia and applies aprovado when autoApprove is true', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body: parsedBody });

      if (url.endsWith('/app/installations')) {
        return jsonResponse([{ id: 194682860, account: { login: 'ApenasGabs' } }]);
      }
      if (url.endsWith('/app/installations/194682860/access_tokens')) {
        return jsonResponse({ token: 'ghs_test', expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
      }
      if (url.includes('/issues?labels=ferramenta')) {
        return jsonResponse([]);
      }
      if (url.endsWith('/repos/ApenasGabs/devpedia/issues') && method === 'POST') {
        return jsonResponse({ number: 21, title: 'servers', body: parsedBody.body, html_url: 'https://github.com/ApenasGabs/devpedia/issues/21' }, 201);
      }
      return jsonResponse({}, 404);
    });

    const syncer = createDevpediaSync(
      {
        appId: '6291782',
        privateKey: TEST_PEM,
        repo: 'ApenasGabs/devpedia',
        siteUrl: 'https://devpedia-pi.vercel.app',
        autoApprove: true,
      },
      fetchFn,
    );

    const synced = await syncer.sync(makeResult([makeTool()]));
    expect(synced).toHaveLength(1);
    expect(synced[0]).toMatchObject({
      status: 'created',
      issueNumber: 21,
      devpediaUrl: 'https://devpedia-pi.vercel.app/#/ferramenta/servers',
    });

    const createCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/repos/ApenasGabs/devpedia/issues'));
    expect((createCall?.body as { labels: string[] }).labels).toEqual(['ferramenta', 'aprovado']);

    const footer = appendDevpediaFooter('Resumo', synced);
    expect(footer).toContain('📖 Adicionada ao DevPedia: https://devpedia-pi.vercel.app/#/ferramenta/servers (issue #21)');
  });

  it('does not duplicate an existing issue and posts a sanitized comment if missing', async () => {
    const postComments: string[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url.endsWith('/app/installations/194682860/access_tokens')) {
        return jsonResponse({ token: 'ghs_test', expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
      }
      if (url.includes('/issues?labels=ferramenta')) {
        return jsonResponse([
          { number: 9, title: 'servers', body: 'https://github.com/modelcontextprotocol/servers', html_url: 'https://github.com/ApenasGabs/devpedia/issues/9' },
        ]);
      }
      if (url.includes('/issues/9/comments') && method === 'GET') {
        return jsonResponse([]);
      }
      if (url.endsWith('/issues/9/comments') && method === 'POST') {
        const body = JSON.parse(String(init?.body)).body as string;
        postComments.push(body);
        return jsonResponse({ id: 99, body }, 201);
      }
      return jsonResponse({}, 404);
    });

    const syncer = createDevpediaSync(
      {
        appId: '6291782',
        privateKey: TEST_PEM,
        installationId: 194682860,
        repo: 'ApenasGabs/devpedia',
        siteUrl: 'https://devpedia-pi.vercel.app',
        autoApprove: false,
      },
      fetchFn,
    );

    const synced = await syncer.sync(makeResult([makeTool()]));
    expect(synced[0]).toMatchObject({ status: 'commented', issueNumber: 9 });
    expect(postComments).toHaveLength(1);
    expect(postComments[0]).toContain('<!-- devpedia:sommelier -->');
    expect(postComments[0]).not.toContain('SECRET_PRIVATE_PROJECT');
  });
});
