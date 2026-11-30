import { describe, expect, it } from 'vitest';
import { deliverWebhook, isCallbackAllowed, signPayload, verifySignature } from '../src/webhook.js';

describe('signatures', () => {
  it('verifies valid signatures and rejects tampered ones', () => {
    const sig = signPayload('{"a":1}', 's3cret');
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifySignature('{"a":1}', sig, 's3cret')).toBe(true);
    expect(verifySignature('{"a":2}', sig, 's3cret')).toBe(false);
    expect(verifySignature('{"a":1}', undefined, 's3cret')).toBe(false);
  });
});

describe('isCallbackAllowed', () => {
  it('enforces protocol and allowlist', () => {
    expect(isCallbackAllowed('file:///etc/passwd', [])).toBe(false);
    expect(isCallbackAllowed('http://gabot.lan:3091/x', [])).toBe(true);
    expect(isCallbackAllowed('http://gabot.lan:3091/x', ['gabot.lan'])).toBe(true);
    expect(isCallbackAllowed('http://169.254.169.254/latest', ['gabot.lan'])).toBe(false);
  });
});

describe('deliverWebhook', () => {
  it('retries on 5xx and signs the body', async () => {
    const calls: RequestInit[] = [];
    const statuses = [500, 502, 200];
    const fetchFn = async (_url: string, init?: RequestInit): Promise<Response> => {
      calls.push(init ?? {});
      return new Response(null, { status: statuses[calls.length - 1] ?? 200 });
    };
    const ok = await deliverWebhook('http://x/cb', { id: 1 }, { secret: 'k', fetchFn, sleep: async () => undefined });
    expect(ok).toBe(true);
    expect(calls).toHaveLength(3);
    const headers = calls[0]?.headers as Record<string, string>;
    expect(verifySignature(String(calls[0]?.body), headers['x-sommelier-signature'], 'k')).toBe(true);
  });

  it('does not retry on 4xx', async () => {
    let count = 0;
    const fetchFn = async (): Promise<Response> => {
      count++;
      return new Response(null, { status: 404 });
    };
    expect(await deliverWebhook('http://x/cb', {}, { fetchFn, sleep: async () => undefined })).toBe(false);
    expect(count).toBe(1);
  });
});
