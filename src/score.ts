import type { HealthReport, RepoData, Signal } from './types.js';

const DAY_MS = 86_400_000;

export const THRESHOLDS = {
  abandonedAfterDays: 365,
  hypeMaxAgeDays: 90,
  hypeStarsPerDay: 50,
  hypeMaxContributors: 2,
} as const;

const daysBetween = (fromIso: string, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - new Date(fromIso).getTime()) / DAY_MS));

const signal = (key: string, points: number, max: number, note: string): Signal => ({ key, points, max, note });

const pushSignal = (daysSincePush: number): Signal => {
  if (daysSincePush <= 30) return signal('activity', 30, 30, `último push há ${daysSincePush}d`);
  if (daysSincePush <= 90) return signal('activity', 20, 30, `último push há ${daysSincePush}d`);
  if (daysSincePush <= 365) return signal('activity', 10, 30, `último push há ${daysSincePush}d`);
  return signal('activity', 0, 30, `sem push há ${daysSincePush}d`);
};

const releaseSignal = (latestReleaseAt: string | null, now: Date): Signal => {
  if (!latestReleaseAt) return signal('releases', 0, 15, 'sem releases publicadas');
  const days = daysBetween(latestReleaseAt, now);
  return days <= 180
    ? signal('releases', 15, 15, `release recente (${days}d)`)
    : signal('releases', 8, 15, `última release há ${days}d`);
};

const contributorsSignal = (count: number | null): Signal => {
  if (count === null) return signal('contributors', 6, 20, 'contribuidores desconhecidos');
  if (count >= 10) return signal('contributors', 20, 20, `${count} contribuidores`);
  if (count >= 3) return signal('contributors', 12, 20, `${count} contribuidores`);
  if (count === 2) return signal('contributors', 6, 20, '2 contribuidores');
  return signal('contributors', 0, 20, 'mantido por 1 pessoa');
};

/** Log scale: 10★≈4, 100★≈8, 1k★≈11, 10k★+≈15. */
const starsSignal = (stars: number): Signal => {
  const points = Math.min(15, Math.round(Math.log10(Math.max(stars, 1)) * 3.75));
  return signal('stars', points, 15, `${stars.toLocaleString('en-US')} estrelas`);
};

export const scoreRepo = (repo: RepoData, now: Date = new Date()): HealthReport => {
  const ageDays = Math.max(1, daysBetween(repo.createdAt, now));
  const daysSincePush = daysBetween(repo.pushedAt, now);
  const starsPerDay = repo.stars / ageDays;

  const signals: Signal[] = [
    pushSignal(daysSincePush),
    releaseSignal(repo.latestReleaseAt, now),
    repo.license ? signal('license', 10, 10, `licença ${repo.license}`) : signal('license', 0, 10, 'sem licença'),
    contributorsSignal(repo.contributors),
    starsSignal(repo.stars),
    signal(
      'docs',
      (repo.description ? 5 : 0) + (repo.homepage ? 5 : 0),
      10,
      repo.homepage ? 'tem descrição e site/docs' : repo.description ? 'tem descrição, sem site/docs' : 'sem descrição',
    ),
  ];

  const abandoned = repo.archived || daysSincePush > THRESHOLDS.abandonedAfterDays;
  let score = signals.reduce((sum, s) => sum + s.points, 0);
  if (repo.archived) score = Math.min(score, 10);

  const hypeFlags: string[] = [];
  if (
    ageDays <= THRESHOLDS.hypeMaxAgeDays &&
    starsPerDay >= THRESHOLDS.hypeStarsPerDay &&
    (repo.contributors ?? 1) <= THRESHOLDS.hypeMaxContributors
  ) {
    hypeFlags.push(`explodiu rápido (${Math.round(starsPerDay)}★/dia em ${ageDays}d) com pouca gente mantendo`);
  }
  if (ageDays <= 30) hypeFlags.push(`projeto muito novo (${ageDays}d)`);
  if (!repo.license) hypeFlags.push('sem licença: uso em projeto pode ser juridicamente arriscado');
  if (repo.isFork) hypeFlags.push('é um fork; verifique o projeto original');
  if (repo.archived) hypeFlags.push('repositório arquivado');

  return { score, signals, hypeFlags, abandoned };
};
