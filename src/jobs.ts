import { randomUUID } from 'node:crypto';
import type { EvaluationResult } from './types.js';

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  id: string;
  url: string;
  status: JobStatus;
  callbackUrl?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  result?: EvaluationResult;
  text?: string;
  error?: string;
}

export interface JobQueueOptions {
  concurrency: number;
  maxQueued: number;
  retentionMs: number;
  run: (job: Job) => Promise<{ result: EvaluationResult; text: string }>;
  onFinished?: (job: Job) => Promise<void>;
}

export class QueueFullError extends Error {
  constructor() {
    super('Fila cheia, tente novamente em instantes.');
    this.name = 'QueueFullError';
  }
}

export const createJobQueue = (opts: JobQueueOptions) => {
  const jobs = new Map<string, Job>();
  const pending: string[] = [];
  let active = 0;

  const touch = (job: Job, patch: Partial<Job>): void => {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  };

  const prune = (): void => {
    const cutoff = Date.now() - opts.retentionMs;
    for (const [id, job] of jobs) {
      if ((job.status === 'done' || job.status === 'failed') && new Date(job.updatedAt).getTime() < cutoff) jobs.delete(id);
    }
  };

  const pump = (): void => {
    while (active < opts.concurrency && pending.length > 0) {
      const id = pending.shift();
      const job = id ? jobs.get(id) : undefined;
      if (!job) continue;
      active++;
      touch(job, { status: 'running' });
      opts
        .run(job)
        .then(({ result, text }) => touch(job, { status: 'done', result, text }))
        .catch((err: unknown) => touch(job, { status: 'failed', error: err instanceof Error ? err.message : String(err) }))
        .then(() => opts.onFinished?.(job))
        .catch(() => undefined)
        .finally(() => {
          active--;
          pump();
        });
    }
  };

  const enqueue = (input: Pick<Job, 'url' | 'callbackUrl' | 'metadata'>): Job => {
    prune();
    if (pending.length >= opts.maxQueued) throw new QueueFullError();
    const now = new Date().toISOString();
    const job: Job = { id: randomUUID(), status: 'queued', createdAt: now, updatedAt: now, ...input };
    jobs.set(job.id, job);
    pending.push(job.id);
    pump();
    return job;
  };

  const get = (id: string): Job | undefined => jobs.get(id);

  const stats = () => ({ active, queued: pending.length, stored: jobs.size });

  return { enqueue, get, stats };
};

export type JobQueue = ReturnType<typeof createJobQueue>;
