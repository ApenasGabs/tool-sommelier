import { sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { logger } from './logger.js';
import { renderText } from './render.js';
import type { EvaluationResult, FetchFn, ToolEvaluation } from './types.js';

const GITHUB_API = 'https://api.github.com';
const SOMMELIER_MARKER = '<!-- devpedia:sommelier -->';
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

const OSI_LICENSE_RX = /^(MIT|Apache-2\.0|GPL-.*|LGPL-.*|AGPL-.*|BSD-.*|MPL-2\.0|ISC|Unlicense|CC0-1\.0|Zlib|0BSD|EUPL-.*)$/i;

const CATEGORY_RULES: { label: string; rx: RegExp }[] = [
  { label: 'MCP & Servidores de Agentes', rx: /\b(model[\s-]context[\s-]protocol|mcp[\s-]?server|@modelcontextprotocol|fastmcp|mcp[\s-]client|mcp[\s-]tool)\b/i },
  { label: 'IA, LLMs & Agentes', rx: /\b(llm|gpt|openai|anthropic|claude|gemini|ollama|vllm|llama\.cpp|ai[\s-]agents?|agentic|rag|embeddings?|machine[\s-]learning|comfyui|whisper)\b/i },
  { label: 'Homelab & Self-host', rx: /\b(self-?host(?:ed|ing)?|homelab|home[\s-]server|casaos|zimaos|coolify|dokploy|proxmox|portainer|tailscale|reverse[\s-]proxy)\b/i },
  { label: 'Banco de dados & ORM', rx: /\b(database|orm|sql|postgres(?:ql)?|sqlite|mysql|mongodb|redis|drizzle|prisma|kysely|vector[\s-]db)\b/i },
  { label: 'Frontend & UI', rx: /\b(frontend|front-end|ui[\s-]+(?:kit|library|components?)|component[\s-]+library|tailwind|css|react[\s-]+components?|animation)\b/i },
  { label: 'Backend & APIs', rx: /\b(backend|back-end|api[\s-]+(?:server|framework)|rest(?:ful)?[\s-]+api|graphql|web[\s-]+framework|hono|fastify|express|rpc)\b/i },
  { label: 'Testes & Qualidade', rx: /\b(test(?:ing|s)?|e2e|playwright|vitest|jest|cypress|lint(?:er|ing)?|formatter|code[\s-]review)\b/i },
  { label: 'DevOps & Infra', rx: /\b(devops|kubernetes|k8s|helm|ci\/cd|terraform|ansible|pulumi|github[\s-]+actions|deployment)\b/i },
  { label: 'Automação & Bots', rx: /\b(automation|workflow|discord[\s-]bot|telegram[\s-]bot|whatsapp[\s-]bot|scraper|crawler|webhook)\b/i },
  { label: 'Observabilidade & SRE', rx: /\b(observability|monitoring|metrics|logs?|tracing|grafana|prometheus|uptime|alerting)\b/i },
  { label: 'Segurança', rx: /\b(security|auth(?:entication|orization)?|oauth|secrets?|encryption|2fa|sso|pentest)\b/i },
  { label: 'Design, UI & Prototipação', rx: /\b(penpot|figma|excalidraw|wirefram|prototyp|design[\s-]tokens?|svg[\s-]editor|icon[\s-]library)\b/i },
  { label: 'Mobile & PWA', rx: /\b(mobile|android|ios|react[\s-]native|flutter|pwa|expo)\b/i },
  { label: 'Dados & Analytics', rx: /\b(analytics|data[\s-]pipeline|etl|dashboard|charts?|jupyter|pandas)\b/i },
  { label: 'Aprendizado, Cursos & Docs', rx: /\b(tutorial|course|curso|roadmap|docs[\s-]generator|documentation|awesome[\s-]list|ebook|cheat[\s-]sheet)\b/i },
  { label: 'Produtividade & DX', rx: /\b(productivity|developer[\s-]experience|dev[\s-]tools?|cli|terminal|tui|editor|neovim|dotfiles|knowledge[\s-]base)\b/i },
];

const TAG_RULES: { tag: string; rx: RegExp }[] = [
  { tag: 'self-hosted', rx: /\b(self-?host(?:ed|ing)?|homelab|docker[\s-]compose|casaos|zimaos|coolify|dokploy|helm[\s-]chart|on-?prem)\b/i },
  { tag: 'roda-local', rx: /\b(local-?first|offline-?first|runs?\s+locally|roda\s+local|ollama|llama\.cpp|local\s+llm|zero\s+cloud)\b/i },
  { tag: 'docker', rx: /\b(dockerfile|docker[\s-]compose|ghcr\.io|docker\s+hub|container\s+image)\b/i },
  { tag: 'mcp-server', rx: /\b(model[\s-]context[\s-]protocol|mcp[\s-]?server|@modelcontextprotocol|fastmcp)\b/i },
  { tag: 'agente-ia', rx: /\b(ai\s+agent|coding\s+agent|agentic|multi-?agent|agent\s+framework)\b/i },
  { tag: 'cli', rx: /\b(cli|command[\s-]line|terminal|tui)\b/i },
  { tag: 'biblioteca', rx: /\b(library|sdk|package|framework|orm|plugin)\b/i },
];

export interface DevpediaConfig {
  appId: string;
  privateKey: string;
  installationId?: number;
  repo: string;
  siteUrl: string;
  autoApprove: boolean;
}

export interface DevpediaSyncItem {
  toolName: string;
  slug: string;
  status: 'created' | 'existing' | 'commented';
  issueNumber: number;
  issueUrl: string;
  devpediaUrl: string;
}

interface GitHubIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
}

interface GitHubComment {
  id: number;
  body?: string;
  user?: { type?: string };
}

export const devpediaConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): DevpediaConfig | undefined => {
  const appId = env.DEVPEDIA_APP_ID?.trim();
  if (!appId) return undefined;

  let privateKey = env.DEVPEDIA_APP_PRIVATE_KEY?.trim();
  if (privateKey) {
    privateKey = privateKey.replace(/\\n/g, '\n');
  } else if (env.DEVPEDIA_APP_PRIVATE_KEY_PATH?.trim()) {
    try {
      privateKey = readFileSync(env.DEVPEDIA_APP_PRIVATE_KEY_PATH.trim(), 'utf8');
    } catch (err) {
      logger.warn('devpedia private key unreadable', { path: env.DEVPEDIA_APP_PRIVATE_KEY_PATH, err: String(err) });
      return undefined;
    }
  }
  if (!privateKey) return undefined;

  const rawInstallId = env.DEVPEDIA_INSTALLATION_ID?.trim();
  const installationId = rawInstallId && /^\d+$/.test(rawInstallId) ? Number(rawInstallId) : undefined;

  return {
    appId,
    privateKey,
    installationId,
    repo: env.DEVPEDIA_REPO?.trim() || 'ApenasGabs/devpedia',
    siteUrl: (env.DEVPEDIA_SITE_URL?.trim() || 'https://devpedia-pi.vercel.app').replace(/\/+$/, ''),
    autoApprove: env.DEVPEDIA_AUTO_APPROVE === 'true',
  };
};

const b64url = (input: string | Buffer): string =>
  Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

export const createAppJwt = (appId: string, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)): string => {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ iat: nowSec - 60, exp: nowSec + 540, iss: appId }));
  const data = `${header}.${payload}`;
  const signature = b64url(sign('RSA-SHA256', Buffer.from(data), privateKeyPem));
  return `${data}.${signature}`;
};

export const slugify = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

const toolNameFromRepo = (fullName: string): string => fullName.split('/')[1] || fullName;

const combinedText = (tool: ToolEvaluation): string =>
  [
    tool.repo.fullName,
    tool.repo.description,
    tool.repo.topics.join(' '),
    tool.explanation.digest?.intro,
    ...(tool.explanation.digest?.features ?? []),
  ]
    .filter(Boolean)
    .join('\n');

export const inferCategory = (tool: ToolEvaluation): string => {
  const text = combinedText(tool);
  for (const rule of CATEGORY_RULES) {
    if (rule.rx.test(text)) return rule.label;
  }
  return 'Produtividade & DX';
};

export const inferTags = (tool: ToolEvaluation): string[] => {
  const tags = new Set<string>();
  const text = combinedText(tool);
  if (tool.repo.license && OSI_LICENSE_RX.test(tool.repo.license.trim())) {
    tags.add('open-source');
  } else if (/\b(open-?source|oss|foss)\b/i.test(text)) {
    tags.add('open-source');
  }
  if (tool.repo.language?.toLowerCase() === 'dockerfile') {
    tags.add('docker');
  }
  for (const rule of TAG_RULES) {
    if (rule.rx.test(text)) tags.add(rule.tag);
  }
  return [...tags];
};

/**
 * Formats a GitHub Issue body matching DevPedia's Issue Form ("Sugerir ferramenta").
 * Strictly excludes any private profile/fit data.
 */
export const formatDevpediaIssueBody = (tool: ToolEvaluation): string => {
  const desc = (tool.explanation.summary?.what || tool.explanation.digest?.intro || tool.repo.description || '').trim();
  const category = inferCategory(tool);
  const tags = inferTags(tool);
  const tagsBlock = tags.length > 0 ? tags.map((t) => `- [x] ${t}`).join('\n') : '_No response_';

  return [
    '### Link principal',
    '',
    tool.repo.url,
    '',
    '### O que é',
    '',
    desc || '_No response_',
    '',
    '### Categoria principal',
    '',
    category,
    '',
    '### Tags',
    '',
    tagsBlock,
    '',
    '### Alternativas ou parecidas',
    '',
    '_No response_',
    '',
    '### Como você usa ou por que recomenda',
    '',
    `Avaliada automaticamente pelo **tool-sommelier** (${tool.repo.fullName}).`,
  ].join('\n');
};

const normalizeRepoKey = (value: string): string | null => {
  const m = value.match(/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)/i);
  if (!m?.[1]) return null;
  return m[1].replace(/\.git$/i, '').toLowerCase();
};

export const findExistingIssue = (issues: GitHubIssue[], tool: ToolEvaluation): GitHubIssue | undefined => {
  const targetRepo = tool.repo.fullName.toLowerCase();
  const targetName = toolNameFromRepo(tool.repo.fullName);
  const targetSlug = slugify(targetName);
  const targetUrl = tool.repo.url.replace(/\/+$/, '').toLowerCase();

  return issues.find((issue) => {
    if (slugify(issue.title) === targetSlug) return true;
    const body = issue.body ?? '';
    const bodyRepo = normalizeRepoKey(body);
    if (bodyRepo && bodyRepo === targetRepo) return true;
    if (body.toLowerCase().includes(targetUrl)) return true;
    return false;
  });
};

const buildSanitizedComment = (tool: ToolEvaluation): string => {
  const sanitizedTool: ToolEvaluation = {
    ...tool,
    fit: { level: 'none', matches: [], interests: [] },
  };
  const syntheticResult: EvaluationResult = {
    input: tool.repo.url,
    source: { kind: 'github', url: tool.repo.url },
    tools: [sanitizedTool],
    warnings: [],
    evaluatedAt: new Date().toISOString(),
    durationMs: 0,
  };
  const rendered = renderText(syntheticResult, 'pt-BR', { showVerdict: true });
  return [
    SOMMELIER_MARKER,
    '### 🍷 Avaliação do tool-sommelier',
    rendered,
    '---',
    '_Moderação: aplique `aprovado` para publicar e, opcionalmente, `radar:adotar` · `radar:testar` · `radar:avaliar` · `radar:evitar`._',
  ].join('\n\n');
};

export const createGitHubAppTokenProvider = (config: DevpediaConfig, fetchFn: FetchFn = fetch) => {
  let cachedToken: string | null = null;
  let expiresAtMs = 0;
  let resolvedInstallId: number | undefined = config.installationId;

  const ghRequest = async <T>(path: string, token: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetchFn(`${GITHUB_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'tool-sommelier-bot',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      throw new Error(`GitHub ${init.method ?? 'GET'} ${path} -> HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  };

  const getToken = async (): Promise<string> => {
    if (cachedToken && Date.now() < expiresAtMs - TOKEN_REFRESH_MARGIN_MS) {
      return cachedToken;
    }
    const jwt = createAppJwt(config.appId, config.privateKey);
    if (!resolvedInstallId) {
      const owner = config.repo.split('/')[0]?.toLowerCase();
      const installs = await ghRequest<Array<{ id: number; account?: { login?: string } }>>('/app/installations', jwt);
      const match = installs.find((i) => i.account?.login?.toLowerCase() === owner) ?? installs[0];
      if (!match) throw new Error('Nenhuma instalação encontrada para o GitHub App tool-sommelier.');
      resolvedInstallId = match.id;
    }
    const tokenRes = await ghRequest<{ token: string; expires_at: string }>(
      `/app/installations/${resolvedInstallId}/access_tokens`,
      jwt,
      { method: 'POST' },
    );
    cachedToken = tokenRes.token;
    expiresAtMs = new Date(tokenRes.expires_at).getTime() || Date.now() + 50 * 60 * 1000;
    return cachedToken;
  };

  return { getToken, ghRequest };
};

export const createDevpediaSync = (config: DevpediaConfig, fetchFn: FetchFn = fetch) => {
  const { getToken, ghRequest } = createGitHubAppTokenProvider(config, fetchFn);

  const sync = async (result: EvaluationResult): Promise<DevpediaSyncItem[]> => {
    const candidates = result.tools.filter((t) => t.confidence === 'high');
    if (candidates.length === 0) return [];

    const token = await getToken();
    const openIssues = await ghRequest<GitHubIssue[]>(
      `/repos/${config.repo}/issues?labels=ferramenta&state=open&per_page=100`,
      token,
    );

    const items: DevpediaSyncItem[] = [];
    for (const tool of candidates) {
      const name = toolNameFromRepo(tool.repo.fullName);
      const slug = slugify(name);
      const existing = findExistingIssue(openIssues, tool);

      if (!existing) {
        const labels = ['ferramenta'];
        if (config.autoApprove && tool.verdict.level !== 'red') {
          labels.push('aprovado');
        }
        const created = await ghRequest<GitHubIssue>(`/repos/${config.repo}/issues`, token, {
          method: 'POST',
          body: JSON.stringify({
            title: name,
            body: formatDevpediaIssueBody(tool),
            labels,
          }),
        });
        openIssues.push(created);
        items.push({
          toolName: name,
          slug,
          status: 'created',
          issueNumber: created.number,
          issueUrl: created.html_url,
          devpediaUrl: `${config.siteUrl}/#/ferramenta/${slug}`,
        });
        continue;
      }

      const comments = await ghRequest<GitHubComment[]>(
        `/repos/${config.repo}/issues/${existing.number}/comments?per_page=100`,
        token,
      );
      const hasBotComment = comments.some((c) => c.user?.type === 'Bot' && c.body?.includes(SOMMELIER_MARKER));
      let status: DevpediaSyncItem['status'] = 'existing';
      if (!hasBotComment) {
        await ghRequest(`/repos/${config.repo}/issues/${existing.number}/comments`, token, {
          method: 'POST',
          body: JSON.stringify({ body: buildSanitizedComment(tool) }),
        });
        status = 'commented';
      }

      items.push({
        toolName: name,
        slug: slugify(existing.title) || slug,
        status,
        issueNumber: existing.number,
        issueUrl: existing.html_url,
        devpediaUrl: `${config.siteUrl}/#/ferramenta/${slugify(existing.title) || slug}`,
      });
    }

    return items;
  };

  return { sync };
};

export const appendDevpediaFooter = (text: string, items: DevpediaSyncItem[]): string => {
  if (items.length === 0) return text;
  const lines = items.map((item) =>
    item.status === 'created'
      ? `📖 Adicionada ao DevPedia: ${item.devpediaUrl} (issue #${item.issueNumber})`
      : `📖 DevPedia: ${item.devpediaUrl}`,
  );
  return `${text}\n\n${lines.join('\n')}`;
};
