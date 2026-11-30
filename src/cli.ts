#!/usr/bin/env node
import { evaluateUrl, UnsupportedInputError } from './evaluate.js';
import { loadProfile } from './profile.js';
import { renderText, resolveLocale } from './render.js';

const USAGE = `Usage: sommelier evaluate <url> [--json] [--profile <file.yml>] [--locale pt-BR|en]

Supported links: Instagram Reels/posts, GitHub repos, npm and PyPI packages.
Env: GITHUB_TOKEN, SOMMELIER_PROFILE, SOMMELIER_LOCALE, YTDLP_PATH, YTDLP_COOKIES`;

const flagValue = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const run = async (argv: string[]): Promise<number> => {
  const [command, url] = argv;
  if (command !== 'evaluate' || !url || url.startsWith('--')) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const profile = await loadProfile(flagValue(argv, '--profile') ?? process.env.SOMMELIER_PROFILE);
  const locale = resolveLocale(flagValue(argv, '--locale') ?? process.env.SOMMELIER_LOCALE);
  try {
    const result = await evaluateUrl(url, { profile });
    process.stdout.write(`${argv.includes('--json') ? JSON.stringify(result, null, 2) : renderText(result, locale)}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`${err instanceof UnsupportedInputError ? err.message : `Error: ${(err as Error).message}`}\n`);
    return 1;
  }
};

run(process.argv.slice(2)).then((code) => process.exit(code));
