import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import type { Profile, ProfileProject } from './types.js';

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];

export const parseProfile = (source: string): Profile => {
  const raw = parse(source) as unknown;
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const projects: ProfileProject[] = Array.isArray(obj.projects)
    ? obj.projects
        .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
        .filter((p) => typeof p.name === 'string')
        .map((p) => ({
          name: String(p.name),
          languages: strings(p.languages),
          topics: strings(p.topics),
          dependencies: strings(p.dependencies),
        }))
    : [];
  return { interests: strings(obj.interests), projects };
};

export const loadProfile = async (path: string | undefined): Promise<Profile> => {
  if (!path?.trim()) return {};
  return parseProfile(await readFile(path.trim(), 'utf8'));
};

export const hasProfileData = (profile: Profile): boolean =>
  (profile.projects?.length ?? 0) > 0 || (profile.interests?.length ?? 0) > 0;
