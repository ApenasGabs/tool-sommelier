import type { EvaluationResult, ToolEvaluation, VerdictLevel } from './types.js';

export type Locale = 'pt-BR' | 'en';

type LabelKey = VerdictLevel | 'title' | 'health' | 'fit' | 'alerts' | 'lowConfidence' | 'noTools' | 'from';
type Labels = Record<LabelKey, string>;

const LABELS: Record<Locale, Labels> = {
  'pt-BR': {
    green: '🟢 Vale testar',
    yellow: '🟡 Interessante, com ressalvas',
    red: '🔴 Hype ou abandonado',
    title: '🍷 Sommelier de Ferramentas',
    health: 'Saúde',
    fit: 'Encaixe',
    alerts: 'Alertas',
    lowConfidence: '⚠️ Palpite (sem link direto no post), confira se é a ferramenta certa',
    noTools: 'Não encontrei nenhum repositório para avaliar nesse link.',
    from: 'Fonte',
  },
  en: {
    green: '🟢 Worth trying',
    yellow: '🟡 Interesting, with caveats',
    red: '🔴 Hype or abandoned',
    title: '🍷 Tool Sommelier',
    health: 'Health',
    fit: 'Fit',
    alerts: 'Alerts',
    lowConfidence: '⚠️ Best guess (no direct link in the post), double-check it is the right tool',
    noTools: 'No repository found to evaluate for this link.',
    from: 'Source',
  },
};

const renderTool = (tool: ToolEvaluation, l: Labels): string => {
  const { repo, health, fit, verdict } = tool;
  const lines = [
    `*${repo.fullName}* — ${l[verdict.level]}`,
    repo.description ? `_${repo.description}_` : '',
    `⭐ ${repo.stars.toLocaleString('en-US')} · ${repo.language ?? '?'} · ${repo.license ?? 'no license'}`,
    `${l.health}: ${health.score}/100 — ${health.signals.map((s) => s.note).join(', ')}`,
  ];
  if (fit.matches.length > 0) {
    lines.push(`${l.fit}: ${fit.matches.map((m) => `${m.project} (${m.reasons.join('; ')})`).join(' | ')}`);
  } else if (fit.interests.length > 0) {
    lines.push(`${l.fit}: ${fit.interests.join(', ')}`);
  }
  if (health.hypeFlags.length > 0) lines.push(`${l.alerts}: ${health.hypeFlags.join('; ')}`);
  lines.push(`→ ${verdict.reasons.join('; ')}`);
  if (tool.confidence === 'low') lines.push(l.lowConfidence);
  lines.push(repo.url);
  return lines.filter(Boolean).join('\n');
};

export const renderText = (result: EvaluationResult, locale: Locale = 'pt-BR'): string => {
  const l = LABELS[locale];
  const header = [l.title];
  if (result.source.author) header.push(`${l.from}: @${result.source.author}`);
  if (result.tools.length === 0) {
    return [...header, '', l.noTools, ...result.warnings.map((w) => `⚠️ ${w}`)].join('\n');
  }
  return [...header, '', result.tools.map((t) => renderTool(t, l)).join('\n\n'), ...result.warnings.map((w) => `⚠️ ${w}`)]
    .join('\n')
    .trim();
};

export const resolveLocale = (value: string | undefined): Locale => (value === 'en' ? 'en' : 'pt-BR');
