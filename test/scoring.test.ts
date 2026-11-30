import { describe, expect, it } from 'vitest';
import { fitRepo } from '../src/fit.js';
import { scoreRepo } from '../src/score.js';
import { decideVerdict } from '../src/verdict.js';
import type { Profile } from '../src/types.js';
import { makeRepo, NOW } from './fixtures.js';

const profile: Profile = {
  interests: ['self-hosted'],
  projects: [
    { name: 'web', languages: ['TypeScript'], topics: ['react', 'vite'], dependencies: ['express'] },
    { name: 'bot', languages: ['Python'], topics: ['whatsapp'], dependencies: [] },
  ],
};

describe('scoreRepo', () => {
  it('scores a healthy, active project high', () => {
    const report = scoreRepo(makeRepo(), NOW);
    expect(report.score).toBeGreaterThanOrEqual(90);
    expect(report.abandoned).toBe(false);
    expect(report.hypeFlags).toEqual([]);
  });

  it('marks stale or archived repos as abandoned and caps archived score', () => {
    expect(scoreRepo(makeRepo({ pushedAt: '2024-01-01T00:00:00Z' }), NOW).abandoned).toBe(true);
    const archived = scoreRepo(makeRepo({ archived: true }), NOW);
    expect(archived.abandoned).toBe(true);
    expect(archived.score).toBeLessThanOrEqual(10);
  });

  it('flags star explosions maintained by one person', () => {
    const report = scoreRepo(
      makeRepo({ createdAt: '2026-11-09T12:00:00Z', stars: 8000, contributors: 1, license: null, latestReleaseAt: null }),
      NOW,
    );
    expect(report.hypeFlags.some((f) => f.includes('explodiu rápido'))).toBe(true);
    expect(report.hypeFlags.some((f) => f.includes('sem licença'))).toBe(true);
  });
});

describe('fitRepo', () => {
  it('matches projects by language family and shared topics', () => {
    const fit = fitRepo(makeRepo({ language: 'JavaScript' }), profile);
    expect(fit.level).toBe('high');
    expect(fit.matches[0]?.project).toBe('web');
    expect(fit.matches.find((m) => m.project === 'bot')).toBeUndefined();
  });

  it('returns none when nothing overlaps', () => {
    expect(fitRepo(makeRepo({ language: 'Rust', topics: ['kernel'] }), profile).level).toBe('none');
  });

  it('uses interests as a medium signal', () => {
    expect(fitRepo(makeRepo({ language: 'Go', topics: ['self-hosted'] }), profile).level).toBe('medium');
  });
});

describe('decideVerdict', () => {
  it('is green for solid repos that fit', () => {
    const repo = makeRepo();
    expect(decideVerdict(scoreRepo(repo, NOW), fitRepo(repo, profile), true).level).toBe('green');
  });

  it('is yellow for solid repos that do not fit the profile', () => {
    const repo = makeRepo({ language: 'Rust', topics: [] });
    expect(decideVerdict(scoreRepo(repo, NOW), fitRepo(repo, profile), true).level).toBe('yellow');
  });

  it('is green without a profile when solid, red when abandoned', () => {
    const repo = makeRepo();
    expect(decideVerdict(scoreRepo(repo, NOW), fitRepo(repo, {}), false).level).toBe('green');
    const stale = makeRepo({ pushedAt: '2023-01-01T00:00:00Z' });
    expect(decideVerdict(scoreRepo(stale, NOW), fitRepo(stale, {}), false).level).toBe('red');
  });
});
