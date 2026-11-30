import type { FitReport, HealthReport, Verdict } from './types.js';

export const VERDICT_THRESHOLDS = { green: 65, yellow: 40 } as const;

export const decideVerdict = (health: HealthReport, fit: FitReport, hasProfile: boolean): Verdict => {
  const reasons: string[] = [];

  if (health.abandoned) {
    reasons.push('projeto abandonado ou arquivado');
    return { level: 'red', reasons };
  }

  if (health.score < VERDICT_THRESHOLDS.yellow) {
    reasons.push(`saúde baixa (${health.score}/100)`);
    return { level: 'red', reasons };
  }

  const solid = health.score >= VERDICT_THRESHOLDS.green && health.hypeFlags.length <= 1;
  reasons.push(solid ? `projeto sólido (${health.score}/100)` : `saúde ok, mas com ressalvas (${health.score}/100)`);

  if (!hasProfile) {
    return { level: solid ? 'green' : 'yellow', reasons };
  }

  if (fit.level === 'none') {
    reasons.push('não encaixa claramente nos seus projetos');
    return { level: 'yellow', reasons };
  }

  reasons.push(fit.level === 'high' ? 'encaixa bem nos seus projetos' : 'pode ser útil em algum projeto');
  return { level: solid ? 'green' : 'yellow', reasons };
};
