import { execFile } from 'node:child_process';

export interface ReelMetadata {
  url: string;
  author?: string;
  caption: string;
}

export type ExecFileFn = (file: string, args: string[], timeoutMs: number) => Promise<string>;

const MAX_BUFFER = 20 * 1024 * 1024;

export const defaultExecFile: ExecFileFn = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: MAX_BUFFER }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message).trim().split('\n').slice(-2).join(' ');
        reject(new Error(`${file.split('/').pop() ?? file} failed: ${detail}`));
        return;
      }
      resolve(stdout);
    });
  });

interface YtDlpInfo {
  description?: string | null;
  title?: string | null;
  uploader?: string | null;
  channel?: string | null;
  uploader_id?: string | null;
  webpage_url?: string | null;
}

/**
 * Reads Reels metadata (caption, author) with yt-dlp without downloading the video.
 * The URL must come from detectLinks() so only known hosts reach the binary.
 */
export const fetchReelMetadata = async (
  url: string,
  exec: ExecFileFn = defaultExecFile,
  opts: { binary?: string; cookies?: string; timeoutMs?: number } = {},
): Promise<ReelMetadata> => {
  const binary = opts.binary || process.env.YTDLP_PATH || 'yt-dlp';
  const cookies = opts.cookies ?? process.env.YTDLP_COOKIES ?? '';
  // Carousels (/p/) list one entry per slide and image slides have no formats: read the first slide only, never fail on it.
  const args = ['--dump-json', '--skip-download', '--no-warnings', '--no-playlist', '--playlist-items', '1', '--ignore-no-formats-error'];
  if (cookies.trim()) args.push('--cookies', cookies.trim());
  args.push('--', url);

  const stdout = await exec(binary, args, opts.timeoutMs ?? 60_000);
  const entries = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as YtDlpInfo];
      } catch {
        return [];
      }
    });
  const info = entries.find((e) => e.description?.trim()) ?? entries[0];
  if (!info) throw new Error('yt-dlp não devolveu metadados do post');
  const caption = [info.description, info.title].filter((v): v is string => Boolean(v)).join('\n');
  const author = info.channel || info.uploader_id || info.uploader || undefined;
  return { url: info.webpage_url || url, author: author ?? undefined, caption };
};
