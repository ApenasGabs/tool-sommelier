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
  exec?: ExecFileFn;
}

export interface MediaText {
  transcript: string;
  ocr: string;
  skipped: string[];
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
    tesseractLang: env.TESSERACT_LANG || 'eng',
    maxFrames: Number(env.SOMMELIER_OCR_FRAMES) || 12,
  };
};

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 160);

/**
 * Downloads the video into a private temp dir and extracts spoken (whisper.cpp) and on-screen (tesseract) text.
 * Every step is optional: missing binaries/models are reported in `skipped` instead of failing.
 */
export const extractMediaText = async (url: string, opts: MediaOptions): Promise<MediaText> => {
  const exec = opts.exec ?? defaultExecFile;
  const dir = await mkdtemp(join(tmpdir(), 'sommelier-'));
  const skipped: string[] = [];
  let transcript = '';
  let ocr = '';
  try {
    // Instagram serves DASH (separate audio/video): prefer a muxed file, else merge best ≤720p video + audio.
    const dlArgs = ['-f', 'b[height<=720][vcodec!=none][acodec!=none]/bv*[height<=720]+ba/b', '--merge-output-format', 'mp4', '--max-filesize', '80M', '--no-playlist', '--playlist-items', '1', '--ignore-no-formats-error', '--no-warnings', '-o', join(dir, 'video.%(ext)s')];
    if (opts.cookies?.trim()) dlArgs.push('--cookies', opts.cookies.trim());
    dlArgs.push('--', url);
    await exec(opts.ytdlp || 'yt-dlp', dlArgs, 120_000);
    const video = (await readdir(dir)).find((f) => f.startsWith('video.'));
    if (!video) throw new Error('post sem vídeo (imagem ou carrossel sem vídeo no 1º slide)');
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
      const texts: string[] = [];
      for (const frame of frames) {
        const out = await exec(opts.tesseract || 'tesseract', [join(dir, frame), 'stdout', '-l', opts.tesseractLang || 'eng'], 30_000);
        if (out.trim()) texts.push(out.trim());
      }
      ocr = [...new Set(texts)].join('\n');
    } catch (err) {
      skipped.push(`OCR: ${reason(err)}`);
    }
  } catch (err) {
    skipped.push(`download do vídeo: ${reason(err)}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { transcript, ocr, skipped };
};
