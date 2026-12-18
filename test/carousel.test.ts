import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { extractMediaText } from '../src/extract/media.js';
import { fetchReelMetadata } from '../src/extract/reels.js';
import { extractNameCandidates } from '../src/names.js';

describe('carousel / image posts', () => {
  it('reads metadata from multi-entry output and asks yt-dlp not to fail on image slides', async () => {
    const calls: string[][] = [];
    const exec = async (_file: string, args: string[]): Promise<string> => {
      calls.push(args);
      return [
        JSON.stringify({ id: 'img', description: null, uploader_id: 'eduardo' }),
        'not json',
        JSON.stringify({ id: 'v1', description: 'Chama CLI-Anything: aberto, de graça', channel: 'eduardocavalcanti' }),
      ].join('\n');
    };
    const meta = await fetchReelMetadata('https://www.instagram.com/p/DgZuGYEGtVX/', exec);
    expect(meta.caption).toContain('CLI-Anything');
    expect(meta.author).toBe('eduardocavalcanti');
    expect(calls[0]).toEqual(expect.arrayContaining(['--ignore-no-formats-error', '--playlist-items', '1']));
  });

  it('fails clearly when yt-dlp returns no metadata at all', async () => {
    await expect(fetchReelMetadata('https://www.instagram.com/p/x12345/', async () => '')).rejects.toThrow('metadados');
  });

  it('does not append generic title when description is present, falling back to title only when empty', async () => {
    const withDesc = await fetchReelMetadata('https://www.instagram.com/p/x1/', async () =>
      JSON.stringify({ description: 'Happier lets you orchestrate agents.', title: 'Video by githubprojects', uploader_id: 'githubprojects' }),
    );
    expect(withDesc.caption).toBe('Happier lets you orchestrate agents.');

    const noDesc = await fetchReelMetadata('https://www.instagram.com/p/x2/', async () =>
      JSON.stringify({ description: '', title: 'Video by githubprojects', uploader_id: 'githubprojects' }),
    );
    expect(noDesc.caption).toBe('Video by githubprojects');
  });

  it('falls back to image/carousel slides OCR when yt-dlp finds no video formats', async () => {
    const calls: string[][] = [];
    const exec = async (file: string, args: string[]): Promise<string> => {
      calls.push([file, ...args]);
      if (file === 'yt-dlp' && !args.includes('--write-thumbnail')) {
        throw new Error('ERROR: [Instagram] DgfyXEVT4h7: No video formats found!');
      }
      if (file === 'yt-dlp' && args.includes('--write-thumbnail')) {
        const out = args[args.indexOf('-o') + 1] ?? '';
        await writeFile(out.replace('%(autonumber)02d.%(ext)s', '01.png'), 'png1');
        await writeFile(out.replace('%(autonumber)02d.%(ext)s', '02.png'), 'png2');
        await writeFile(out.replace('%(autonumber)02d.%(ext)s', '03.png'), 'png3');
        return '';
      }
      if (file === 'tesseract') {
        const img = args[0] ?? '';
        if (img.endsWith('01.png')) return 'happier - control room';
        if (img.endsWith('02.png')) return 'happier - control room';
        return '/plugin marketplace add clipy-recorder/clipy';
      }
      throw new Error(`unexpected ${file}`);
    };

    const media = await extractMediaText('https://www.instagram.com/p/DgfyXEVT4h7/', { exec, maxSlides: 8 });
    expect(media.source).toBe('image');
    expect(media.ocr).toBe('happier - control room\n/plugin marketplace add clipy-recorder/clipy');
    expect(media.skipped).toEqual([]);
    const thumbCall = calls.find((c) => c.includes('--write-thumbnail'));
    expect(thumbCall).toEqual(expect.arrayContaining(['--skip-download', '--convert-thumbnails', 'png', '--playlist-items', '1:8']));
  });

  it('downloads only the first slide and reports image-only posts as skipped', async () => {
    const calls: string[][] = [];
    const media = await extractMediaText('https://www.instagram.com/p/x12345/', {
      exec: async (_file, args) => {
        calls.push(args);
        return '';
      },
    });
    expect(calls[0]).toEqual(expect.arrayContaining(['--playlist-items', '1', '--ignore-no-formats-error']));
    expect(media.skipped.join(' ')).toContain('post sem vídeo');
  });
});

describe('name extraction from real captions', () => {
  it('catches "Chama CLI-Anything" and ignores "Code" from "Claude Code"', () => {
    const caption =
      'Tem um repositório no GitHub que deixa o Claude Code controlar qualquer software, mesmo que ele não tenha MCP. Chama CLI-Anything.\n\n' +
      'Ele cria a própria conexão com o seu Claude Code. Os MCPs não morreram.';
    const names = extractNameCandidates([caption], ['erickcastilio.ia']).map((c) => c.name);
    expect(names[0]).toBe('CLI-Anything');
    expect(names).not.toContain('Code');
  });

  it('accepts "Conheça o X" and "O nome é X"', () => {
    expect(extractNameCandidates(['Conheça o Zed, editor rápido']).map((c) => c.name)).toContain('Zed');
    expect(extractNameCandidates(['O nome é Ollama e roda local']).map((c) => c.name)).toContain('Ollama');
  });
});
