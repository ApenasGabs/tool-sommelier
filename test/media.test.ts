import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractMediaText } from '../src/extract/media.js';

/** Simulates yt-dlp/ffmpeg/whisper-cli/tesseract by creating the files they would create. */
const fakeExec = (opts: { transcript?: string; ocr?: string; failTesseract?: boolean; dirs?: string[] } = {}) =>
  async (file: string, args: string[]): Promise<string> => {
    if (file === 'yt-dlp') {
      const out = args[args.indexOf('-o') + 1] ?? '';
      opts.dirs?.push(dirname(out));
      await writeFile(out.replace('%(ext)s', 'mp4'), 'video');
      return '';
    }
    if (file === 'ffmpeg') {
      const target = args.at(-1) ?? '';
      if (target.endsWith('.wav')) await writeFile(target, 'wav');
      else for (const n of ['01', '02']) await writeFile(target.replace('%02d', n), 'png');
      return '';
    }
    if (file === 'whisper-cli') {
      await writeFile(`${args[args.indexOf('-of') + 1]}.txt`, opts.transcript ?? '');
      return '';
    }
    if (file === 'tesseract') {
      if (opts.failTesseract) throw new Error('spawn tesseract ENOENT');
      return opts.ocr ?? '';
    }
    throw new Error(`unexpected ${file}`);
  };

describe('extractMediaText', () => {
  it('returns transcript and deduplicated OCR text and removes the temp dir', async () => {
    const dirs: string[] = [];
    const media = await extractMediaText('https://www.instagram.com/reel/AbCdE123/', {
      whisperModel: '/models/ggml-base.bin',
      exec: fakeExec({ transcript: 'acessa github.com/acme/fast-tool', ocr: 'FAST TOOL', dirs }),
    });
    expect(media.transcript).toContain('github.com/acme/fast-tool');
    expect(media.ocr).toBe('FAST TOOL');
    expect(media.skipped).toEqual([]);
    expect(dirs).toHaveLength(1);
    expect(existsSync(join(dirs[0] ?? '/nope'))).toBe(false);
  });

  it('reports skipped steps instead of failing', async () => {
    const media = await extractMediaText('https://www.instagram.com/reel/AbCdE123/', { exec: fakeExec({ failTesseract: true }) });
    expect(media.transcript).toBe('');
    expect(media.skipped.some((s) => s.includes('WHISPER_MODEL'))).toBe(true);
    expect(media.skipped.some((s) => s.startsWith('OCR'))).toBe(true);
  });

  it('reports download failures', async () => {
    const media = await extractMediaText('https://www.instagram.com/reel/AbCdE123/', {
      exec: async () => {
        throw new Error('login required');
      },
    });
    expect(media.skipped[0]).toContain('download do vídeo');
  });
});
