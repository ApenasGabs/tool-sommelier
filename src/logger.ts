type Level = 'info' | 'warn' | 'error';

const write = (level: Level, message: string, detail?: unknown): void => {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg: message,
    ...(detail === undefined ? {} : { detail: detail instanceof Error ? detail.message : detail }),
  });
  (level === 'info' ? process.stdout : process.stderr).write(`${line}\n`);
};

/** Minimal structured logger (JSON lines) used by the HTTP server. */
export const logger = {
  info: (message: string, detail?: unknown): void => write('info', message, detail),
  warn: (message: string, detail?: unknown): void => write('warn', message, detail),
  error: (message: string, detail?: unknown): void => write('error', message, detail),
};
