/** Deterministic extraction of tool-name candidates from post text (caption, transcript, OCR). */

export interface NameCandidate {
  name: string;
  score: number;
  reasons: string[];
}

/** Captures a capitalized name or a lowercase name containing digits (n8n). Trigger words accept either case. */
const NAME = String.raw`["“'«]?([A-Z][\w.+-]{2,30}|[a-z][\w.+-]*\d[\w.+-]*)`;

const STRONG_PATTERNS: RegExp[] = [
  new RegExp(String.raw`\b(?:[Ll]ink|[Ss]ite|[Rr]epo|[Rr]eposit[óo]rio|[Pp]rojeto|[Ff]erramenta|[Aa]pp|[Aa]plicativo|[Bb]iblioteca|[Ll]ib)\s+(?:d[oa]s?\s+|chamad[oa]\s+|open[- ]source\s+)?` + NAME, 'g'),
  new RegExp(String.raw`\b(?:(?:[Ss]e )?[Cc]hama|[Cc]hamad[oa]|[Cc]onhe[çc](?:am?|a) o|[Oo] nome (?:dele |dela )?é|[Aa]presento o|[Ii]nstala o|[Uu]sa o|[Tt]estei o)\s+` + NAME, 'g'),
  new RegExp(String.raw`\b(?:[Cc]alled|[Nn]amed|[Cc]heck out|[Mm]eet|[Ii]ntroducing|[Tt]ry)\s+` + NAME, 'g'),
];

/** Sentence/paragraph start followed by a descriptive tool verb (e.g. "Happier lets you...", "Clipy records..."). */
const SENTENCE_VERB_RE =
  /(?:^|[.!?\n]\s*)\s*([A-Z][\w.+-]{2,30})\s+(?:lets|allows|enables|records|captures|turns|converts|helps|makes|builds|runs|automates|orchestrates|manages|tracks|monitors|generates|creates|deploys|connects|syncs|is\s+(?:an?|the)\s+(?:open[- ]source|free|local|fast|lightweight|simple|new|ai|cli|tool|app|library|framework|platform)|deixa|permite|grava|transforma|converte|ajuda|cria|roda|automatiza|orquestra|gerencia|conecta|é\s+um[a]?\s+(?:ferramenta|projeto|app|biblioteca|plataforma))\b/gm;

/** Short-link slug after a CTA (e.g. "Explore it here: osp.fyi/happier") — used as a text candidate only, never fetched. */
const CTA_SLUG_RE =
  /\b(?:explore(?:\s+it)?(?:\s+here)?|try(?:\s+it)?(?:\s+here)?|check(?:\s+it)?(?:\s+out)?|available\s+at|get\s+it(?:\s+at)?|download(?:\s+at)?|acesse|veja(?:\s+em)?|baixe(?:\s+em)?|confira(?:\s+em)?|link)\s*[:\-]?\s*(?:https?:\/\/)?(?!(?:www\.)?(?:github\.com|instagram\.com|npmjs\.com|pypi\.org|youtube\.com|youtu\.be)\b)[a-z0-9.-]+\.[a-z]{2,10}\/([A-Za-z0-9][A-Za-z0-9._-]{2,30})\b/gi;

/** Platforms and generic words that are rarely "the tool" a post is about. */
const STOP_NAMES = new Set(
  ('google workspace gmail microsoft outlook office cloudflare github gitlab instagram whatsapp youtube tiktok facebook meta ' +
    'twitter linkedin amazon aws apple iphone android windows linux macos mac chrome firefox safari openai chatgpt gpt claude ' +
    'gemini vercel netlify docker internet brasil você voce eu ele ela eles elas se comente comenta salva salve segue siga link direct ' +
    'the this that these those they we he she it here there what which who how when where why now just also even only more most ' +
    'some many all each every both few other another such isso isto aqui agora tudo cada outro outra mais menos quem como onde quando ' +
    'and you your free open source oss api app ai ia code mcp mcps').split(' '),
);

const normalize = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

const isPlausible = (name: string): boolean => {
  const n = normalize(name);
  return n.length >= 3 && n.length <= 30 && !STOP_NAMES.has(name.toLowerCase()) && !STOP_NAMES.has(n) && !/^\d+$/.test(n);
};

const cleanToken = (raw: string): string => raw.replace(/[.,;:!?)"”'»]+$/, '');

export const extractNameCandidates = (texts: string[], exclude: string[] = [], limit = 3): NameCandidate[] => {
  const excluded = new Set(exclude.map(normalize).filter(Boolean));
  const byKey = new Map<string, NameCandidate>();
  const add = (raw: string, points: number, reason: string): void => {
    const name = cleanToken(raw);
    if (!isPlausible(name) || excluded.has(normalize(name))) return;
    const key = normalize(name);
    const current = byKey.get(key) ?? { name, score: 0, reasons: [] };
    current.score += points;
    if (!current.reasons.includes(reason)) current.reasons.push(reason);
    byKey.set(key, current);
  };

  for (const text of texts) {
    if (!text) continue;
    for (const pattern of STRONG_PATTERNS) {
      for (const m of text.matchAll(pattern)) if (m[1]) add(m[1], 3, `citado como "${m[0].trim()}"`);
    }
    for (const m of text.matchAll(SENTENCE_VERB_RE)) {
      if (m[1]) add(m[1], 3, `descrito em "${m[0].trim()}"`);
    }
    for (const m of text.matchAll(CTA_SLUG_RE)) {
      if (m[1]) add(m[1], 3, `citado em "${m[0].trim()}"`);
    }
    for (const m of text.matchAll(/\b([A-Z][A-Za-z0-9]+(?:-[A-Z][A-Za-z0-9]*)+|[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+|[a-z]+[A-Z][A-Za-z0-9]+|[A-Za-z]+\d+[A-Za-z0-9]*|[A-Za-z][\w-]*\.(?:js|ai|dev|io|sh|py))\b/g)) {
      if (m[1]) add(m[1], 2, 'nome com formato de projeto');
    }
    // Capitalized words that do not start a sentence or a line.
    for (const m of text.matchAll(/(?<=[^.!?:\n]\s)([A-Z][a-zà-ú0-9]{2,}(?:[A-Z][\w]+)?)\b/g)) {
      if (m[1]) add(m[1], 1, 'nome próprio no texto');
    }
  }

  // Repeated mentions across caption/transcript/OCR count as extra evidence.
  for (const candidate of byKey.values()) {
    const key = normalize(candidate.name);
    const sources = texts.filter((t) => t && normalize(t).includes(key)).length;
    if (sources > 1) {
      candidate.score += sources - 1;
      candidate.reasons.push(`aparece em ${sources} fontes (legenda/fala/tela)`);
    }
  }

  return [...byKey.values()].filter((c) => c.score >= 2).sort((a, b) => b.score - a.score).slice(0, limit);
};

export const nameMatches = (candidate: string, repoName: string): 'exact' | 'partial' | null => {
  const c = normalize(candidate);
  const r = normalize(repoName);
  if (!c || !r) return null;
  if (c === r) return 'exact';
  if (r.startsWith(c) || r.endsWith(c) || c.startsWith(r)) return 'partial';
  return null;
};
