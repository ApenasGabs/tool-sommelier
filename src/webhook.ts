import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FetchFn } from './types.js';

export const SIGNATURE_HEADER = 'x-sommelier-signature';

export const signPayload = (body: string, secret: string): string =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

/** Use this on the receiving side to authenticate deliveries. */
export const verifySignature = (body: string, signature: string | undefined, secret: string): boolean => {
  if (!signature) return false;
  const expected = Buffer.from(signPayload(body, secret));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
};

export const isCallbackAllowed = (callbackUrl: string, allowlist: string[]): boolean => {
  let url: URL;
  try {
    url = new URL(callbackUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (allowlist.length === 0) return true;
  return allowlist.includes(url.hostname.toLowerCase());
};

export interface DeliveryOptions {
  secret?: string;
  attempts?: number;
  baseDelayMs?: number;
  fetchFn?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** POSTs the payload; retries on network errors and 5xx/429 with exponential backoff. */
export const deliverWebhook = async (url: string, payload: unknown, opts: DeliveryOptions = {}): Promise<boolean> => {
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': 'tool-sommelier' };
  if (opts.secret) headers[SIGNATURE_HEADER] = signPayload(body, opts.secret);
  const attempts = opts.attempts ?? 3;
  const fetchFn = opts.fetchFn ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchFn(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
      if (res.ok) return true;
      if (res.status < 500 && res.status !== 429) return false;
    } catch {
      // network error: retry
    }
    if (attempt < attempts) await sleep((opts.baseDelayMs ?? 1000) * 4 ** (attempt - 1));
  }
  return false;
};
