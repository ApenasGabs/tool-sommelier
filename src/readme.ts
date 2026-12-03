/** Deterministic README digest: what the project is, its main features and how to start. No AI involved. */

export interface ReadmeDigest {
  title: string | null;
  intro: string | null;
  features: string[];
  gettingStarted: { section: string; steps: string[] } | null;
}

interface Section {
  heading: string;
  lines: string[];
}

const MAX_INTRO = 420;
const MAX_FEATURES = 6;
const MAX_STEPS = 5;

const FEATURE_HEADING = /features?|funcionalidades|recursos|highlights|what (it|you) (does|get)|capabilities|why\b/i;
const START_HEADING = /getting started|quick ?start|install|setup|deploy|self-?host|usage|how to (use|run)|como (usar|rodar|instalar)|instala|run it|running/i;
/** List markers: markdown (-, *, +, 1.) and the unicode bullets common in emoji-styled READMEs. */
const BULLET = String.raw`(?:[-*+•·–]|\d+\.)`;

const SKIP_HEADING = /screenshots?|demo|license|licen[çc]a|contribut|sponsor|star history|acknowledg|credits|table of contents|toc\b/i;

/** Removes HTML, images, badges and link syntax, keeping readable text. */
export const stripMarkdown = (line: string): string =>
  line
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|\*|_)(\S[^*_]*?)\1/g, '$2')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…`);

const splitSections = (markdown: string): { title: string | null; preamble: string[]; sections: Section[] } => {
  const lines = markdown.replace(/\r/g, '').split('\n');
  let title: string | null = null;
  const preamble: string[] = [];
  const sections: Section[] = [];
  let current: Section | null = null;
  let inFence = false;

  for (const raw of lines) {
    if (/^\s*```/.test(raw)) inFence = !inFence;
    const heading = !inFence ? /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw) : null;
    if (heading?.[1] && heading[2]) {
      const text = stripMarkdown(heading[2]);
      if (heading[1].length === 1 && !title && !current) {
        title = text;
        continue;
      }
      current = { heading: text, lines: [] };
      sections.push(current);
      continue;
    }
    // Emoji/HTML-styled READMEs often open with <h1 align="center">Title</h1> instead of "# Title".
    const htmlTitle = !inFence && !title && !current ? /<h1[^>]*>(.*?)<\/h1>/i.exec(raw) : null;
    if (htmlTitle?.[1] && stripMarkdown(htmlTitle[1])) {
      title = stripMarkdown(htmlTitle[1]);
      continue;
    }
    (current ? current.lines : preamble).push(raw);
  }
  return { title, preamble, sections };
};

const squash = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** True when the paragraph only repeats the title/tagline (e.g. the <h1> text or the repo description). */
const isRepeat = (paragraph: string, known: string[]): boolean => {
  const p = squash(paragraph);
  return known.some((k) => {
    const s = squash(k);
    return s.length > 0 && (p === s || s.includes(p));
  });
};

/** First prose paragraph that is not just the title: skips HTML-only, badge-only, list, table and code lines. */
const firstParagraph = (lines: string[], known: string[] = []): string | null => {
  let paragraph: string[] = [];
  let inFence = false;
  const flush = (): string | null => {
    const text = paragraph.join(' ');
    paragraph = [];
    return text && !isRepeat(text, known) ? clip(text, MAX_INTRO) : null;
  };
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const isStructural = new RegExp(String.raw`^\s*(\||${BULLET}\s|>)`).test(raw);
    const text = isStructural ? '' : stripMarkdown(raw);
    const meaningful = text.length >= 25 && /[a-zà-ú]{3,}/i.test(text);
    if (meaningful) paragraph.push(text);
    else if (paragraph.length > 0) {
      const found = flush();
      if (found) return found;
    }
  }
  return paragraph.length > 0 ? flush() : null;
};

const listItems = (lines: string[]): string[] =>
  lines
    .filter((l) => new RegExp(String.raw`^\s{0,3}${BULLET}\s+`).test(l))
    .map((l) => stripMarkdown(l.replace(new RegExp(String.raw`^\s*${BULLET}\s+`), '')))
    .filter((t) => t.length > 2);

/** Rows of a markdown table as "Col1: Col2" (header and separator removed). */
const tableRows = (lines: string[]): string[] => {
  const rows = lines.filter((l) => /^\s*\|.*\|\s*$/.test(l));
  if (rows.length < 3) return [];
  return rows.slice(2).map((row) => {
    const cells = row.split('|').slice(1, -1).map((c) => stripMarkdown(c));
    const [name = '', detail = ''] = cells;
    return detail ? `${name}: ${clip(detail, 90)}` : name;
  }).filter(Boolean);
};

const codeLines = (lines: string[]): string[] => {
  const start = lines.findIndex((l) => /^\s*```/.test(l));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && /^\s*```/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
};

/** `description` (the GitHub repo description) is only used to avoid repeating it as the intro. */
export const digestReadme = (markdown: string, description?: string | null): ReadmeDigest => {
  const { title, preamble, sections } = splitSections(markdown);
  const content = sections.filter((s) => !SKIP_HEADING.test(s.heading));
  const known = [title, description].filter((v): v is string => Boolean(v));

  const intro = firstParagraph(preamble, known) ?? (content[0] ? firstParagraph(content[0].lines, known) : null);

  const featureSection = content.find((s) => FEATURE_HEADING.test(s.heading));
  const featureSource = featureSection ? featureSection.lines : preamble;
  const features = (() => {
    const fromList = listItems(featureSource);
    const items = fromList.length > 0 ? fromList : tableRows(featureSource);
    return items.slice(0, MAX_FEATURES).map((f) => clip(f, 140));
  })();

  let gettingStarted: ReadmeDigest['gettingStarted'] = null;
  for (const section of content.filter((s) => START_HEADING.test(s.heading))) {
    const numbered = section.lines.filter((l) => /^\s{0,3}\d+\.\s+/.test(l));
    const steps = numbered.length > 0 ? listItems(numbered) : codeLines(section.lines);
    if (steps.length > 0) {
      gettingStarted = { section: section.heading, steps: steps.slice(0, MAX_STEPS).map((s) => clip(s, 160)) };
      break;
    }
  }

  return { title, intro, features, gettingStarted };
};

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}+#.-]{2,}/gu;

const STOPWORDS = new Set(
  ('the and for with that this from your you are can have not but all use using into will its was were has more than also when ' +
    'que com para uma um uns umas dos das nos nas por pra pro mais como você voce seu sua seus suas isso esse essa este esta ' +
    'ele ela eles elas ser ter tem são sao foi vai dá dar aqui ali onde quando muito muita todo toda todos todas link post ' +
    'github repository repositório repositorio open source free grátis gratis').split(' '),
);

/** Distinct lowercase words (≥3 chars, no stopwords) used to compare a post with a README. */
export const vocabulary = (text: string): Set<string> => {
  const words = new Set<string>();
  for (const m of text.toLowerCase().matchAll(WORD_RE)) {
    const w = m[0].replace(/[.-]+$/, '');
    if (w.length >= 3 && !STOPWORDS.has(w)) words.add(w);
  }
  return words;
};

export const sharedTerms = (postText: string, readme: string): string[] => {
  const post = vocabulary(postText);
  return [...vocabulary(readme)].filter((w) => post.has(w));
};
