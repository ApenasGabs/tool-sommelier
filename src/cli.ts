#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { evaluateUrl, UnsupportedInputError } from './evaluate.js';
import { browserPageOptionsFromEnv } from './extract/browserPage.js';
import { mediaOptionsFromEnv } from './extract/media.js';
import { llmConfigFromEnv } from './llm.js';
import { translateConfigFromEnv, translateMessage } from './translate.js';
import { generateProfile, profileToYaml } from './profileGen.js';
import { loadProfile } from './profile.js';
import { renderText, resolveLocale } from './render.js';

const USAGE = `Usage:
  sommelier evaluate <url> [--json] [--verdict] [--profile <file.yml>] [--locale pt-BR|en]
  sommelier profile generate --user <github-user> [--months 12] [--out profile.yml]

Supported links: Instagram Reels/posts, GitHub repos, npm and PyPI packages, or public HTTP(S) tool pages.
Env: GITHUB_TOKEN, SOMMELIER_PROFILE, SOMMELIER_LOCALE, YTDLP_PATH, YTDLP_COOKIES,
     WHISPER_MODEL, TESSERACT_LANG, BROWSER_USE_WORKER_URL, SOMMELIER_LLM (none|gemini|groq|ollama)`;

const flagValue = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const runProfileGenerate = async (argv: string[]): Promise<number> => {
  const user = flagValue(argv, '--user');
  if (!user) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const { profile, warnings } = await generateProfile({ user, months: Number(flagValue(argv, '--months')) || 12 });
  const yaml = profileToYaml(profile, user);
  for (const w of warnings) process.stderr.write(`⚠️ ${w}\n`);
  const out = flagValue(argv, '--out');
  if (out) {
    await writeFile(out, yaml, 'utf8');
    process.stderr.write(`perfil salvo em ${out} (${profile.projects?.length ?? 0} projetos)\n`);
  } else {
    process.stdout.write(yaml);
  }
  return 0;
};

const run = async (argv: string[]): Promise<number> => {
  if (argv[0] === 'profile' && argv[1] === 'generate') return runProfileGenerate(argv);
  const [command, url] = argv;
  if (command !== 'evaluate' || !url || url.startsWith('--')) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const profile = await loadProfile(flagValue(argv, '--profile') ?? process.env.SOMMELIER_PROFILE);
  const locale = resolveLocale(flagValue(argv, '--locale') ?? process.env.SOMMELIER_LOCALE);
  try {
    const result = await evaluateUrl(url, {
      profile,
      media: mediaOptionsFromEnv(),
      browserPage: browserPageOptionsFromEnv(),
      llm: llmConfigFromEnv(),
    });
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    const message = await translateMessage(result, translateConfigFromEnv(process.env, locale));
    const showVerdict = argv.includes('--verdict') || process.env.SOMMELIER_SHOW_VERDICT === 'true';
    process.stdout.write(`${renderText(message, locale, { showVerdict })}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`${err instanceof UnsupportedInputError ? err.message : `Error: ${(err as Error).message}`}\n`);
    return 1;
  }
};

run(process.argv.slice(2)).then((code) => process.exit(code));
