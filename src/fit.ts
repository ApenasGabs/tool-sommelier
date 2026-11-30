import type { FitLevel, FitReport, Profile, ProjectMatch, RepoData } from './types.js';

const norm = (value: string): string => value.toLowerCase().replace(/[^a-z0-9+#]/g, '');

const toSet = (values: string[] | undefined): Set<string> => new Set((values ?? []).map(norm).filter(Boolean));

/** Tokens that describe the tool: repo name, language and topics. */
const toolTokens = (repo: RepoData): Set<string> => {
  const repoName = repo.fullName.split('/')[1] ?? '';
  return new Set([repoName, ...repo.topics].map(norm).filter(Boolean));
};

const JS_FAMILY = new Set(['javascript', 'typescript']);

const sameLanguageFamily = (a: string, b: string): boolean => a === b || (JS_FAMILY.has(a) && JS_FAMILY.has(b));

export const FIT_WEIGHTS = { language: 1, topic: 2, dependency: 3, alreadyUsing: 1 } as const;

export const fitRepo = (repo: RepoData, profile: Profile): FitReport => {
  const tokens = toolTokens(repo);
  const language = repo.language ? norm(repo.language) : '';
  const repoName = norm(repo.fullName.split('/')[1] ?? '');

  const matches: ProjectMatch[] = [];
  for (const project of profile.projects ?? []) {
    const reasons: string[] = [];
    let score = 0;

    const langs = toSet(project.languages);
    if (language && [...langs].some((l) => sameLanguageFamily(l, language))) {
      score += FIT_WEIGHTS.language;
      reasons.push(`mesma linguagem (${repo.language})`);
    }

    const topics = toSet(project.topics);
    const deps = toSet(project.dependencies);
    const sharedTopics = [...tokens].filter((t) => topics.has(t) || deps.has(t));
    if (sharedTopics.length > 0) {
      score += FIT_WEIGHTS.topic * Math.min(sharedTopics.length, 3);
      reasons.push(`tópicos em comum: ${sharedTopics.slice(0, 3).join(', ')}`);
    }

    if (repoName && deps.has(repoName)) {
      score += FIT_WEIGHTS.alreadyUsing;
      reasons.push('você já usa essa dependência aqui');
    }

    if (score > FIT_WEIGHTS.language) matches.push({ project: project.name, reasons, score });
  }

  const interestSet = toSet(profile.interests);
  const interests = [...tokens].filter((t) => interestSet.has(t));

  matches.sort((a, b) => b.score - a.score);
  const best = matches[0]?.score ?? 0;
  const level: FitLevel = best >= 4 ? 'high' : best >= 2 || interests.length > 0 ? 'medium' : 'none';
  return { level, matches: matches.slice(0, 3), interests };
};
