import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultExecFile, type ExecFileFn } from './reels.js';

export interface MediaOptions {
  ytdlp?: string;
  cookies?: string;
  ffmpeg?: string;
  whisperCli?: string;
  /** Path to a ggml whisper model; transcription is skipped when empty. */
  whisperModel?: string;
  tesseract?: string;
  tesseractLang?: string;
  maxFrames?: number;
  maxSlides?: number;
  exec?: ExecFileFn;
}

export interface MediaText {
  transcript: string;
  ocr: string;
  skipped: string[];
  source?: 'video' | 'image';
}

export const mediaOptionsFromEnv = (env: NodeJS.ProcessEnv = process.env): MediaOptions | false => {
  if ((env.SOMMELIER_MEDIA_FALLBACK ?? 'on').toLowerCase() === 'off') return false;
  return {
    ytdlp: env.YTDLP_PATH || 'yt-dlp',
    cookies: env.YTDLP_COOKIES || '',
    ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
    whisperCli: env.WHISPER_CLI || 'whisper-cli',
    whisperModel: env.WHISPER_MODEL || '',
    tesseract: env.TESSERACT_PATH || 'tesseract',
    tesseractLang: env.TESSERACT_LANG || 'eng+por',
    maxFrames: Number(env.SOMMELIER_OCR_FRAMES) || 12,
    maxSlides: Number(env.SOMMELIER_OCR_SLIDES) || 8,
  };
};

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 160);

const runOcrOnFiles = async (dir: string, files: string[], opts: MediaOptions, exec: ExecFileFn): Promise<string> => {
  const texts: string[] = [];
  for (const file of files) {
    const out = await exec(opts.tesseract || 'tesseract', [join(dir, file), 'stdout', '-l', opts.tesseractLang || 'eng+por'], 30_000);
    if (out.trim()) texts.push(out.trim());
  }
  return [...new Set(texts)].join('\n');
};

const extractImageSlidesOcr = async (
  url: string,
  dir: string,
  opts: MediaOptions,
  exec: ExecFileFn,
): Promise<{ foundSlides: boolean; ocr: string; error?: unknown }> => {
  const maxSlides = Math.max(1, opts.maxSlides ?? 8);
  const slideArgs = [
    '--write-thumbnail',
    '--skip-download',
    '--ignore-no-formats-error',
    '--no-warnings',
    '--playlist-items',
    `1:${maxSlides}`,
    '--convert-thumbnails',
    'png',
    '-o',
    join(dir, 'slide_%(autonumber)02d.%(ext)s'),
  ];
  if (opts.cookies?.trim()) slideArgs.push('--cookies', opts.cookies.trim());
  slideArgs.push('--', url);
  try {
    await exec(opts.ytdlp || 'yt-dlp', slideArgs, 120_000);
  } catch (err) {
    return { foundSlides: false, ocr: '', error: err };
  }
  const slides = (await readdir(dir)).filter((f) => /^slide_.*\.png$/i.test(f)).sort();
  if (slides.length === 0) return { foundSlides: false, ocr: '' };
  try {
    const ocr = await runOcrOnFiles(dir, slides, opts, exec);
    return { foundSlides: true, ocr };
  } catch (err) {
    return { foundSlides: true, ocr: '', error: err };
  }
};

/**
 * Downloads the video into a private temp dir and extracts spoken (whisper.cpp) and on-screen (tesseract) text.
 * When a post has no video (image or carousel), falls back to downloading slide thumbnails as PNG and running OCR.
 * Every step is optional: missing binaries/models are reported in `skipped` instead of failing.
 */
export const extractMediaText = async (url: string, opts: MediaOptions): Promise<MediaText> => {
  const exec = opts.exec ?? defaultExecFile;
  const dir = await mkdtemp(join(tmpdir(), 'sommelier-'));
  const skipped: string[] = [];
  let transcript = '';
  let ocr = '';
  let source: 'video' | 'image' | undefined;
  try {
    // Instagram serves DASH (separate audio/video): prefer a muxed file, else merge best ≤720p video + audio.
    const dlArgs = ['-f', 'b[height<=720][vcodec!=none][acodec!=none]/bv*[height<=720]+ba/b', '--merge-output-format', 'mp4', '--max-filesize', '80M', '--no-playlist', '--playlist-items', '1', '--ignore-no-formats-error', '--no-warnings', '-o', join(dir, 'video.%(ext)s')];
    if (opts.cookies?.trim()) dlArgs.push('--cookies', opts.cookies.trim());
    dlArgs.push('--', url);

    let videoErr: unknown;
    try {
      await exec(opts.ytdlp || 'yt-dlp', dlArgs, 120_000);
    } catch (err) {
      videoErr = err;
    }

    const video = videoErr ? undefined : (await readdir(dir)).find((f) => f.startsWith('video.'));
    if (video) {
      source = 'video';
      const videoPath = join(dir, video);

      if (opts.whisperModel) {
        try {
          const wav = join(dir, 'audio.wav');
          await exec(opts.ffmpeg || 'ffmpeg', ['-y', '-loglevel', 'error', '-i', videoPath, '-ac', '1', '-ar', '16000', '-t', '300', wav], 60_000);
          await exec(opts.whisperCli || 'whisper-cli', ['-m', opts.whisperModel, '-f', wav, '-l', 'auto', '-nt', '-otxt', '-of', join(dir, 'transcript')], 240_000);
          transcript = (await readFile(join(dir, 'transcript.txt'), 'utf8')).trim();
        } catch (err) {
          skipped.push(`transcrição: ${reason(err)}`);
        }
      } else {
        skipped.push('transcrição: WHISPER_MODEL não configurado');
      }

      try {
        const maxFrames = opts.maxFrames ?? 12;
        await exec(
          opts.ffmpeg || 'ffmpeg',
          ['-y', '-loglevel', 'error', '-i', videoPath, '-vf', 'fps=1/2,scale=1280:-2', '-frames:v', String(maxFrames), join(dir, 'frame_%02d.png')],
          60_000,
        );
        const frames = (await readdir(dir)).filter((f) => f.startsWith('frame_')).sort();
        ocr = await runOcrOnFiles(dir, frames, opts, exec);
      } catch (err) {
        skipped.push(`OCR: ${reason(err)}`);
      }
    } else {
      const imageResult = await extractImageSlidesOcr(url, dir, opts, exec);
      if (imageResult.foundSlides) {
        source = 'image';
        ocr = imageResult.ocr;
        if (imageResult.error) skipped.push(`OCR: ${reason(imageResult.error)}`);
      } else if (videoErr) {
        skipped.push(`download do vídeo: ${reason(videoErr)}`);
      } else {
        skipped.push('post sem vídeo (imagem ou carrossel sem vídeo no 1º slide)');
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { transcript, ocr, skipped, ...(source ? { source } : {}) };
};
