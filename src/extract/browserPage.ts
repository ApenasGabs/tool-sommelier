import { isIP } from 'node:net';
import type { FetchFn } from '../types.js';

export const DEFAULT_BROWSER_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_HTML_CHARS = 250_000;
export const DEFAULT_MAX_TEXT_CHARS = 50_000;
export const DEFAULT_MAX_LINKS = 100;

export interface BrowserPageOptions {
  workerUrl?: string;
  timeoutMs?: number;
  maxHtmlChars?: number;
  maxTextChars?: number;
  maxLinks?: number;
}

export interface BrowserPageLink {
  href: string;
  text: string;
}

export interface BrowserPageWorkerResponse {
  ok: boolean;
  url?: string;
  final_url?: string;
  title?: string;
  html?: string;
  text?: string;
  links?: Array<{ href?: unknown; text?: unknown }>;
  blocked_hint?: string | null;
  error?: string;
}

export type BrowserPageSkipReason =
  | 'disabled'
  | 'ssrf'
  | 'blocked'
  | 'http-error'
  | 'worker-failed'
  | 'invalid-worker-url'
  | 'error';

export interface BrowserPageResult {
  ok: boolean;
  url: string;
  finalUrl?: string;
  title: string;
  text: string;
  links: BrowserPageLink[];
  blockedHint?: string;
  skippedReason?: BrowserPageSkipReason;
  warning?: string;
}

export interface UrlValidationResult {
  ok: boolean;
  url?: string;
  reason?: string;
}

const INTERNAL_HOSTNAMES = new Set(['localhost', 'ip6-localhost', 'ip6-loopback']);
const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa'];

export const browserPageOptionsFromEnv = (env: NodeJS.ProcessEnv = process.env): BrowserPageOptions => ({
  workerUrl: env.BROWSER_USE_WORKER_URL?.trim() || '',
  timeoutMs: Number(env.BROWSER_USE_WORKER_TIMEOUT_MS) || DEFAULT_BROWSER_TIMEOUT_MS,
});

const isPrivateOrReservedIpv4 = (octets: readonly number[]): boolean => {
  const [a = -1, b = -1, c = -1] = octets;
  if (a < 0 || a > 255 || b < 0 || b > 255) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return a >= 224;
};

const parseIpv6Groups = (raw: string): number[] | null => {
  const withoutZone = raw.split('%')[0] ?? raw;
  const halves = withoutZone.split('::');
  if (halves.length > 2) return null;

  const expandSide = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(':');
    const groups: number[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i] ?? '';
      if (part.includes('.')) {
        if (i !== parts.length - 1) return null;
        const octets = part.split('.').map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        groups.push(((octets[0] ?? 0) << 8) | (octets[1] ?? 0), ((octets[2] ?? 0) << 8) | (octets[3] ?? 0));
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
        groups.push(parseInt(part, 16));
      }
    }
    return groups;
  };

  const left = expandSide(halves[0] ?? '');
  const right = halves.length === 2 ? expandSide(halves[1] ?? '') : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;

  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
};

const isPrivateOrReservedIpv6 = (host: string): boolean => {
  const groups = parseIpv6Groups(host);
  if (!groups || groups.length !== 8) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;

  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    if (g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;
    if (g5 === 0xffff || g5 === 0) {
      return isPrivateOrReservedIpv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff]);
    }
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
};

const stripBrackets = (host: string): string =>
  host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;

/**
 * Validates that a target URL is a public HTTP(S) endpoint, blocking SSRF targets
 * (non-HTTP/S schemes, credentials, localhost, RFC1918/link-local/loopback IPs, `.local`).
 */
export const validatePublicHttpUrl = (rawUrl: string): UrlValidationResult => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'URL inválida' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `esquema não permitido (${parsed.protocol.replace(/:$/, '')})` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'credenciais embutidas na URL não são permitidas' };
  }

  const host = stripBrackets(parsed.hostname.toLowerCase().replace(/\.$/, ''));
  if (!host) return { ok: false, reason: 'hostname ausente' };

  if (INTERNAL_HOSTNAMES.has(host) || INTERNAL_SUFFIXES.some((s) => host === s.slice(1) || host.endsWith(s))) {
    return { ok: false, reason: `host interno bloqueado (${host})` };
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    if (isPrivateOrReservedIpv4(host.split('.').map(Number))) {
      return { ok: false, reason: `IP privado/reservado bloqueado (${host})` };
    }
    return { ok: true, url: parsed.toString() };
  }
  if (ipVersion === 6) {
    if (isPrivateOrReservedIpv6(host)) {
      return { ok: false, reason: `IPv6 privado/reservado bloqueado (${host})` };
    }
    return { ok: true, url: parsed.toString() };
  }

  if (!host.includes('.')) {
    return { ok: false, reason: `host local sem TLD bloqueado (${host})` };
  }

  return { ok: true, url: parsed.toString() };
};

export const isPublicHttpUrl = (rawUrl: string): boolean => validatePublicHttpUrl(rawUrl).ok;

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 160);

const sanitizeLinks = (rawLinks: BrowserPageWorkerResponse['links'], maxLinks: number): BrowserPageLink[] => {
  if (!Array.isArray(rawLinks)) return [];
  const clean: BrowserPageLink[] = [];
  for (const item of rawLinks) {
    if (!item || typeof item !== 'object') continue;
    const href = typeof item.href === 'string' ? item.href.trim() : '';
    if (!href) continue;
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    clean.push({ href, text });
    if (clean.length >= maxLinks) break;
  }
  return clean;
};

/**
 * Tier-3 optional extractor: renders a public non-GitHub/npm/PyPI page via `browser-use-worker` (`POST /extract-page`).
 * Never attempts to bypass CAPTCHAs or bot protection when `blocked_hint` is reported.
 */
export const extractBrowserPage = async (
  targetUrl: string,
  opts: BrowserPageOptions = {},
  fetchFn: FetchFn = fetch,
): Promise<BrowserPageResult> => {
  const empty = (skippedReason: BrowserPageSkipReason, warning: string, blockedHint?: string): BrowserPageResult => ({
    ok: false,
    url: targetUrl,
    title: '',
    text: '',
    links: [],
    ...(blockedHint ? { blockedHint } : {}),
    skippedReason,
    warning,
  });

  const workerRaw = opts.workerUrl?.trim() ?? '';
  if (!workerRaw) {
    return empty('disabled', 'camada 3 (browser-use-worker) desabilitada: BROWSER_USE_WORKER_URL não configurado');
  }

  let workerEndpoint: string;
  try {
    const parsedWorker = new URL(workerRaw);
    if (parsedWorker.protocol !== 'http:' && parsedWorker.protocol !== 'https:') {
      return empty('invalid-worker-url', 'BROWSER_USE_WORKER_URL inválido; camada 3 ignorada');
    }
    workerEndpoint = `${workerRaw.replace(/\/+$/, '')}/extract-page`;
  } catch {
    return empty('invalid-worker-url', 'BROWSER_USE_WORKER_URL inválido; camada 3 ignorada');
  }

  const ssrfCheck = validatePublicHttpUrl(targetUrl);
  if (!ssrfCheck.ok || !ssrfCheck.url) {
    return empty('ssrf', `URL bloqueada por proteção SSRF: ${ssrfCheck.reason ?? 'alvo não permitido'}`);
  }

  const timeoutMs = Math.max(100, opts.timeoutMs ?? DEFAULT_BROWSER_TIMEOUT_MS);
  const maxHtmlChars = Math.max(1_000, opts.maxHtmlChars ?? DEFAULT_MAX_HTML_CHARS);
  const maxTextChars = Math.max(500, opts.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS);
  const maxLinks = Math.max(1, opts.maxLinks ?? DEFAULT_MAX_LINKS);

  let res: Response;
  try {
    res = await fetchFn(workerEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'tool-sommelier' },
      body: JSON.stringify({
        url: ssrfCheck.url,
        timeout_ms: timeoutMs,
        max_html_chars: maxHtmlChars,
        max_text_chars: maxTextChars,
        max_links: maxLinks,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return empty('error', `browser-use-worker inacessível: ${reason(err)}`);
  }

  if (!res.ok) {
    return empty('http-error', `browser-use-worker retornou HTTP ${res.status}`);
  }

  let data: BrowserPageWorkerResponse;
  try {
    data = (await res.json()) as BrowserPageWorkerResponse;
  } catch (err) {
    return empty('error', `resposta inválida do browser-use-worker: ${reason(err)}`);
  }

  const blockedHint = typeof data.blocked_hint === 'string' && data.blocked_hint.trim() ? data.blocked_hint.trim() : undefined;
  if (blockedHint) {
    return empty('blocked', `página bloqueada (${blockedHint}); extração encerrada sem tentativa de bypass`, blockedHint);
  }

  if (!data.ok) {
    return empty('worker-failed', `browser-use-worker falhou: ${data.error?.trim() || 'erro desconhecido'}`);
  }

  return {
    ok: true,
    url: ssrfCheck.url,
    finalUrl: typeof data.final_url === 'string' && data.final_url.trim() ? data.final_url.trim() : undefined,
    title: typeof data.title === 'string' ? data.title.trim() : '',
    text: typeof data.text === 'string' ? data.text.trim() : '',
    links: sanitizeLinks(data.links, maxLinks),
  };
};
