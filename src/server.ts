import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { appendDevpediaFooter, createDevpediaSync, devpediaConfigFromEnv, type DevpediaConfig } from './devpedia.js';
import { detectLinks, detectWebUrls } from './detect.js';
import { createCachedEvaluator, type EvaluateDeps } from './evaluate.js';
import { browserPageOptionsFromEnv, isPublicHttpUrl } from './extract/browserPage.js';
import { mediaOptionsFromEnv } from './extract/media.js';
import { createJobQueue, QueueFullError, type Job } from './jobs.js';
import { llmConfigFromEnv } from './llm.js';
import { translateConfigFromEnv, translateMessage, type TranslateConfig } from './translate.js';
import { logger } from './logger.js';
import { loadProfile } from './profile.js';
import { renderText, resolveLocale, type Locale } from './render.js';
import { deliverWebhook, isCallbackAllowed } from './webhook.js';

const MAX_BODY_BYTES = 16 * 1024;
const MAX_METADATA_BYTES = 4 * 1024;

export interface ServerConfig {
  apiToken?: string;
  webhookSecret?: string;
  callbackAllowlist: string[];
  concurrency: number;
  locale: Locale;
  showVerdict: boolean;
  /** Free translation applied to the outgoing text only (never to the evaluation). */
  translate?: TranslateConfig;
  /** Optional GitHub App integration to auto-publish evaluated tools to DevPedia. */
  devpedia?: DevpediaConfig;
  deps?: EvaluateDeps;
}

export const configFromEnv = (env: NodeJS.ProcessEnv = process.env): ServerConfig => ({
  apiToken: env.SOMMELIER_API_TOKEN?.trim() || undefined,
  webhookSecret: env.SOMMELIER_WEBHOOK_SECRET?.trim() || undefined,
  callbackAllowlist: (env.SOMMELIER_CALLBACK_ALLOWLIST ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
  concurrency: Math.max(1, Number(env.SOMMELIER_CONCURRENCY) || 2),
  locale: resolveLocale(env.SOMMELIER_LOCALE),
  showVerdict: env.SOMMELIER_SHOW_VERDICT === 'true',
  translate: translateConfigFromEnv(env, resolveLocale(env.SOMMELIER_LOCALE)),
  devpedia: devpediaConfigFromEnv(env),
});

const send = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Payload muito grande.');
    chunks.push(buf);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'JSON inválido.');
  }
};

const isAuthorized = (req: IncomingMessage, token: string | undefined): boolean => {
  if (!token) return true;
  const header = req.headers.authorization ?? '';
  const received = Buffer.from(header.replace(/^Bearer\s+/i, '').trim());
  const expected = Buffer.from(token);
  return received.length === expected.length && timingSafeEqual(received, expected);
};

const publicJob = (job: Job) => ({
  id: job.id,
  status: job.status,
  url: job.url,
  metadata: job.metadata,
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
  result: job.result,
  text: job.text,
  error: job.error,
});

export const createSommelierServer = (config: ServerConfig): Server => {
  const evaluate = createCachedEvaluator(config.deps);
  const devpediaSync = config.devpedia ? createDevpediaSync(config.devpedia, config.deps?.fetchFn) : null;
  const queue = createJobQueue({
    concurrency: config.concurrency,
    maxQueued: 50,
    retentionMs: 24 * 60 * 60 * 1000,
    run: async (job) => {
      const result = await evaluate(job.url);
      const message = await translateMessage(result, config.translate, config.deps?.fetchFn);
      let text = renderText(message, config.locale, { showVerdict: config.showVerdict });
      if (devpediaSync) {
        try {
          const synced = await devpediaSync.sync(result);
          text = appendDevpediaFooter(text, synced);
        } catch (err) {
          logger.warn('devpedia sync failed', { jobId: job.id, err: err instanceof Error ? err.message : String(err) });
        }
      }
      return { result, text };
    },
    onFinished: async (job) => {
      if (!job.callbackUrl) return;
      await deliverWebhook(job.callbackUrl, publicJob(job), { secret: config.webhookSecret });
    },
  });

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/health') {
      send(res, 200, { ok: true, ...queue.stats() });
      return;
    }

    if (!isAuthorized(req, config.apiToken)) {
      send(res, 401, { error: 'Token inválido ou ausente.' });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/evaluations') {
      const body = await readJson(req);
      const input = typeof body.url === 'string' ? body.url.trim() : '';
      const hasKnownLink = detectLinks(input).length > 0;
      const webUrl = !hasKnownLink ? detectWebUrls(input)[0] : undefined;
      if (!input || (!hasKnownLink && (!webUrl || !isPublicHttpUrl(webUrl)))) {
        throw new HttpError(422, 'Campo "url" ausente ou não suportado (Instagram, GitHub, npm, PyPI ou URL HTTP(S) pública).');
      }
      const callbackUrl = typeof body.callbackUrl === 'string' && body.callbackUrl.trim() ? body.callbackUrl.trim() : undefined;
      if (callbackUrl && !isCallbackAllowed(callbackUrl, config.callbackAllowlist)) {
        throw new HttpError(422, 'callbackUrl inválido ou fora da allowlist.');
      }
      let metadata: Record<string, unknown> | undefined;
      if (body.metadata !== undefined) {
        if (!body.metadata || typeof body.metadata !== 'object' || Array.isArray(body.metadata)) {
          throw new HttpError(422, 'metadata deve ser um objeto.');
        }
        if (JSON.stringify(body.metadata).length > MAX_METADATA_BYTES) throw new HttpError(413, 'metadata muito grande.');
        metadata = body.metadata as Record<string, unknown>;
      }
      try {
        const job = queue.enqueue({ url: input, callbackUrl, metadata });
        send(res, 202, { id: job.id, status: job.status, statusUrl: `/evaluations/${job.id}` });
      } catch (err) {
        if (err instanceof QueueFullError) throw new HttpError(503, err.message);
        throw err;
      }
      return;
    }

    const match = /^\/evaluations\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (req.method === 'GET' && match?.[1]) {
      const job = queue.get(match[1]);
      if (!job) throw new HttpError(404, 'Avaliação não encontrada.');
      send(res, 200, publicJob(job));
      return;
    }

    send(res, 404, { error: 'Rota não encontrada.' });
  };

  return createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (err instanceof HttpError) send(res, err.status, { error: err.message });
      else {
        logger.error('unexpected error', err);
        send(res, 500, { error: 'Erro interno.' });
      }
    });
  });
};

const main = async (): Promise<void> => {
  const config = configFromEnv();
  const profile = await loadProfile(process.env.SOMMELIER_PROFILE);
  const port = Number(process.env.PORT) || 8790;
  if (config.callbackAllowlist.length === 0) {
    logger.warn('SOMMELIER_CALLBACK_ALLOWLIST is empty: any callback host is accepted');
  }
  createSommelierServer({
    ...config,
    deps: {
      profile,
      media: mediaOptionsFromEnv(),
      browserPage: browserPageOptionsFromEnv(),
      llm: llmConfigFromEnv(),
    },
  }).listen(port, () => {
    logger.info('listening', { port });
  });
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err: unknown) => {
    logger.error('failed to start', err);
    process.exit(1);
  });
}
