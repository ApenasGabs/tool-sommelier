import type { DetectedLink } from './types.js';

const GITHUB_RE = /(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})/gi;
const INSTAGRAM_RE = /https?:\/\/(?:www\.)?instagram\.com\/(?:[A-Za-z0-9._]+\/)?(?:reel|reels|p|tv)\/([A-Za-z0-9_-]{5,})/gi;
const NPM_RE = /(?:https?:\/\/)?(?:www\.)?npmjs\.com\/package\/((?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*)/gi;
const PYPI_RE = /(?:https?:\/\/)?pypi\.org\/project\/([A-Za-z0-9][A-Za-z0-9._-]*)/gi;

/** GitHub paths that are not repositories. */
const GITHUB_RESERVED_OWNERS = new Set([
  'orgs', 'topics', 'collections', 'features', 'marketplace', 'sponsors', 'settings',
  'about', 'pricing', 'login', 'join', 'explore', 'trending', 'search', 'apps', 'site',
]);

const cleanRepoName = (raw: string): string => raw.replace(/\.git$/i, '').replace(/[.]+$/, '');

export const detectLinks = (text: string): DetectedLink[] => {
  const found = new Map<string, DetectedLink>();
  const add = (link: DetectedLink): void => {
    const key = `${link.kind}:${link.id.toLowerCase()}`;
    if (!found.has(key)) found.set(key, link);
  };

  for (const m of text.matchAll(GITHUB_RE)) {
    const owner = m[1];
    const name = m[2] ? cleanRepoName(m[2]) : '';
    if (!owner || !name || GITHUB_RESERVED_OWNERS.has(owner.toLowerCase())) continue;
    add({ kind: 'github', id: `${owner}/${name}`, url: `https://github.com/${owner}/${name}` });
  }
  for (const m of text.matchAll(INSTAGRAM_RE)) {
    const code = m[1];
    if (!code) continue;
    add({ kind: 'instagram', id: code, url: `https://www.instagram.com/reel/${code}/` });
  }
  for (const m of text.matchAll(NPM_RE)) {
    const pkg = m[1];
    if (!pkg) continue;
    add({ kind: 'npm', id: pkg, url: `https://www.npmjs.com/package/${pkg}` });
  }
  for (const m of text.matchAll(PYPI_RE)) {
    const pkg = m[1]?.replace(/[.]+$/, '');
    if (!pkg) continue;
    add({ kind: 'pypi', id: pkg, url: `https://pypi.org/project/${pkg}/` });
  }
  return [...found.values()];
};

const GENERIC_HASHTAGS = new Set([
  'programming', 'programacao', 'programação', 'dev', 'developer', 'desenvolvedor', 'tech', 'tecnologia',
  'ai', 'ia', 'coding', 'code', 'codigo', 'código', 'javascript', 'typescript', 'python', 'webdev',
  'frontend', 'backend', 'fullstack', 'opensource', 'github', 'tools', 'ferramentas', 'reels', 'viral',
  'fyp', 'foryou', 'software', 'devlife', 'produtividade', 'productivity', 'dicas', 'tips',
  'inteligenciaartificial', 'artificialintelligence', 'chatgpt', 'llm', 'automation', 'automacao',
]);

/** Non-generic hashtags are weak hints of the tool name when no direct link exists. */
export const extractHashtagHints = (text: string): string[] => {
  const hints: string[] = [];
  for (const m of text.matchAll(/#([\p{L}\p{N}_.-]{2,40})/gu)) {
    const tag = m[1]?.toLowerCase();
    if (tag && !GENERIC_HASHTAGS.has(tag) && !hints.includes(tag)) hints.push(tag);
  }
  return hints.slice(0, 5);
};
