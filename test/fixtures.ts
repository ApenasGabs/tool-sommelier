import type { RepoData } from '../src/types.js';

export const NOW = new Date('2026-11-29T12:00:00Z');

export const makeRepo = (patch: Partial<RepoData> = {}): RepoData => ({
  fullName: 'acme/fast-tool',
  url: 'https://github.com/acme/fast-tool',
  description: 'A fast tool',
  homepage: 'https://fast.tool',
  language: 'TypeScript',
  topics: ['react', 'vite'],
  stars: 12000,
  forks: 300,
  openIssues: 40,
  license: 'MIT',
  archived: false,
  isFork: false,
  createdAt: '2023-01-01T00:00:00Z',
  pushedAt: '2026-11-20T00:00:00Z',
  latestReleaseAt: '2026-10-01T00:00:00Z',
  contributors: 45,
  ...patch,
});
