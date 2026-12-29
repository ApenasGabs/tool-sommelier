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

/** Units and words that show up as "x / y" on screen but are never GitHub owners. */
const HEADER_STOP = new Set(['km', 'm', 'h', 'kg', 'g', 'mb', 'gb', 'tb', 'ms', 's', 'and', 'or', 'e', 'ou', 'per', 'por', 'vs', 'http', 'https']);

/**
 * GitHub page headers read by OCR: "owner / repo", with spaces around the slash and often a line
 * break between the parts. Plain "a/b" without spaces is ignored here (too ambiguous on screen);
 * full github.com links are handled by detectLinks().
 */
export const detectRepoHeaders = (text: string, limit = 3): { owner: string; name: string }[] => {
  const re = /(?<![\w./-])([A-Za-z0-9][A-Za-z0-9-]{0,38})([ \t]*(?:\n[ \t|]*)?)\/([ \t]*(?:\n[ \t|]*)?)([A-Za-z0-9._-]{2,100})/g;
  const found: { owner: string; name: string }[] = [];
  for (const m of text.matchAll(re)) {
    const [, owner = '', before = '', after = '', rawName = ''] = m;
    if (!/\s/.test(before + after)) continue;
    const name = rawName.replace(/[.]+$/, '');
    if (/^\d+$/.test(owner) || !/[A-Za-z]/.test(name) || name.length < 2) continue;
    if (HEADER_STOP.has(owner.toLowerCase()) || HEADER_STOP.has(name.toLowerCase())) continue;
    if (!found.some((f) => f.owner.toLowerCase() === owner.toLowerCase() && f.name.toLowerCase() === name.toLowerCase())) {
      found.push({ owner, name });
    }
    if (found.length >= limit) break;
  }
  return found;
};

const OCR_REF_STOP = new Set([
  ...GITHUB_RESERVED_OWNERS,
  ...HEADER_STOP,
  'input', 'output', 'true', 'false', 'yes', 'no', 'on', 'off', 'read', 'write',
  'src', 'dist', 'lib', 'bin', 'usr', 'var', 'etc', 'tmp', 'home', 'root', 'null',
  'assets', 'images', 'img', 'css', 'js', 'ts', 'docs', 'test', 'tests', 'public', 'static',
  'node_modules', 'plugin', 'plugins', 'add', 'install', 'run', 'build', 'start', 'stop',
  'client', 'server', 'frontend', 'backend', 'audio', 'video', 'text', 'json', 'yaml', 'html',
  'tcp', 'udp', 'utf', 'iso', 'os', 'mac', 'win', 'linux', 'ios', 'android',
  'pro', 'max', 'min', 'avg', 'sum', 'sec', 'hr', 'day', 'week', 'month', 'year',
  'com', 'org', 'net', 'io', 'dev', 'fyi', 'reel', 'reels', 'tv', 'package', 'project',
]);

const KNOWN_LINK_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'npmjs.com',
  'www.npmjs.com',
  'pypi.org',
  'www.pypi.org',
  'instagram.com',
  'www.instagram.com',
]);

const HTTP_URL_RE = /https?:\/\/[^\s<>"{}|\\^`[\]]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?)"'»]+$/;

/**
 * Extracts HTTP(S) URLs pointing to external sites (landing pages, SPAs, docs),
 * excluding GitHub, npm, PyPI and Instagram hosts already handled by Layer 1/2.
 */
export const detectWebUrls = (text: string): string[] => {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const m of text.matchAll(HTTP_URL_RE)) {
    const raw = m[0].replace(TRAILING_PUNCT_RE, '');
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    const host = parsed.hostname.toLowerCase();
    if (KNOWN_LINK_HOSTS.has(host)) continue;
    const normalized = parsed.toString();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  }
  return urls;
};

/**
 * Compact "owner/repo" references without spaces read from OCR (e.g. `clipy-recorder/clipy`).
 * Filters out URLs, paths and common word pairs; callers still validate via GitHub + README terms.
 */
export const detectOcrRepoRefs = (text: string, limit = 5): { owner: string; name: string }[] => {
  const re = /(?<![\w./:@-])([A-Za-z0-9][A-Za-z0-9-]{1,38})\/([A-Za-z0-9][A-Za-z0-9._-]{1,99})(?![\w./-])/g;
  const found: { owner: string; name: string }[] = [];
  for (const m of text.matchAll(re)) {
    const [, owner = '', rawName = ''] = m;
    const name = rawName.replace(/[.]+$/, '');
    if (!/[A-Za-z]/.test(owner) || !/[A-Za-z]/.test(name) || name.length < 2) continue;
    if (OCR_REF_STOP.has(owner.toLowerCase()) || OCR_REF_STOP.has(name.toLowerCase())) continue;
    if (!found.some((f) => f.owner.toLowerCase() === owner.toLowerCase() && f.name.toLowerCase() === name.toLowerCase())) {
      found.push({ owner, name });
    }
    if (found.length >= limit) break;
  }
  return found;
};
