import type { EvaluationResult, ToolEvaluation, VerdictLevel } from './types.js';

export type Locale = 'pt-BR' | 'en';

export interface RenderOptions {
  /** Adds health verdict and project fit (off by default: the message focuses on what the tool is). */
  showVerdict?: boolean;
}

type LabelKey =
  | VerdictLevel
  | 'title' | 'from' | 'what' | 'features' | 'start' | 'signals' | 'found' | 'fit' | 'alerts'
  | 'lowConfidence' | 'noTools' | 'noReadme' | 'pushed' | 'noLicense' | 'translated';
type Labels = Record<LabelKey, string>;

const LABELS: Record<Locale, Labels> = {
  'pt-BR': {
    green: '🟢 Vale testar',
    yellow: '🟡 Interessante, com ressalvas',
    red: '🔴 Hype ou abandonado',
    title: '🍷 Sommelier de Ferramentas',
    from: 'Post de',
    what: '📝 O que é',
    features: '⚙️ Principais recursos',
    start: '🚀 Como começar',
    signals: '📊',
    found: '🔎 Como achei',
    fit: '🎯 Encaixe',
    alerts: '⚠️ Alertas',
    lowConfidence: '⚠️ Identificação incerta: confira se é mesmo essa ferramenta.',
    noTools: 'Não consegui identificar qual ferramenta o post apresenta.',
    noReadme: 'Repositório sem README; veja o link.',
    pushed: 'último push há',
    noLicense: 'sem licença',
    translated: '🌐 Trechos do README com tradução automática',
  },
  en: {
    green: '🟢 Worth trying',
    yellow: '🟡 Interesting, with caveats',
    red: '🔴 Hype or abandoned',
    title: '🍷 Tool Sommelier',
    from: 'Post by',
    what: '📝 What it is',
    features: '⚙️ Main features',
    start: '🚀 Getting started',
    signals: '📊',
    found: '🔎 How I found it',
    fit: '🎯 Fit',
    alerts: '⚠️ Alerts',
    lowConfidence: '⚠️ Uncertain match: double-check it is the right tool.',
    noTools: 'Could not identify which tool the post is about.',
    noReadme: 'Repository has no README; see the link.',
    pushed: 'last push',
    noLicense: 'no license',
    translated: '🌐 README excerpts machine-translated',
  },
};

const DAY_MS = 86_400_000;

const signalsLine = (tool: ToolEvaluation, l: Labels, now: Date): string => {
  const { repo } = tool;
  const days = Math.max(0, Math.floor((now.getTime() - new Date(repo.pushedAt).getTime()) / DAY_MS));
  return [
    `⭐ ${repo.stars.toLocaleString('pt-BR')}`,
    repo.language ?? '?',
    repo.license ?? l.noLicense,
    `${l.pushed} ${days}d`,
    repo.archived ? 'ARQUIVADO' : '',
  ].filter(Boolean).join(' · ');
};

const renderTool = (tool: ToolEvaluation, l: Labels, opts: RenderOptions, now: Date): string => {
  const { repo, explanation } = tool;
  const digest = explanation.digest;
  const name = digest?.title && digest.title.length <= 40 ? digest.title : repo.fullName.split('/')[1] ?? repo.fullName;
  const lines: string[] = [`*${name}* (${repo.fullName})`, `🔗 ${repo.url}`];

  if (explanation.summary) {
    lines.push('', l.what, explanation.summary.what, '', '⚙️ Como funciona', explanation.summary.how);
  } else {
    const what = digest?.intro ?? explanation.description ?? repo.description;
    if (what) lines.push('', l.what, what);
    if (digest && digest.features.length > 0) lines.push('', l.features, ...digest.features.map((f) => `• ${f}`));
  }
  if (digest?.gettingStarted) {
    const numbered = digest.gettingStarted.steps.map((s, i) => `${i + 1}. ${s}`);
    lines.push('', `${l.start} (${digest.gettingStarted.section})`, ...numbered);
  }
  if (!digest && !repo.description) lines.push('', l.noReadme);

  lines.push('', `${l.signals} ${signalsLine(tool, l, now)}`);

  if (opts.showVerdict) {
    lines.push(`${l[tool.verdict.level]}: ${tool.verdict.reasons.join('; ')}`);
    if (tool.fit.matches.length > 0) {
      lines.push(`${l.fit}: ${tool.fit.matches.map((m) => `${m.project} (${m.reasons.join('; ')})`).join(' | ')}`);
    }
    if (tool.health.hypeFlags.length > 0) lines.push(`${l.alerts}: ${tool.health.hypeFlags.join('; ')}`);
  }

  if (tool.evidence.length > 0) lines.push(`${l.found}: ${tool.evidence.join('; ')}`);
  if (tool.confidence === 'low') lines.push(l.lowConfidence);
  if (explanation.translatedBy && !explanation.summary) lines.push(`${l.translated} (${explanation.translatedBy})`);
  return lines.join('\n');
};

export const renderText = (result: EvaluationResult, locale: Locale = 'pt-BR', opts: RenderOptions = {}): string => {
  const l = LABELS[locale];
  const now = new Date(result.evaluatedAt);
  const header = [l.title];
  if (result.source.author) header.push(`${l.from} @${result.source.author}`);
  const body = result.tools.length === 0 ? [l.noTools] : [result.tools.map((t) => renderTool(t, l, opts, now)).join('\n\n———\n\n')];
  return [...header, '', ...body, ...result.warnings.map((w) => `⚠️ ${w}`)].join('\n').trim();
};

export const resolveLocale = (value: string | undefined): Locale => (value === 'en' ? 'en' : 'pt-BR');
