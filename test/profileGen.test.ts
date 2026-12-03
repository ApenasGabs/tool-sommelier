import { describe, expect, it } from 'vitest';
import { parseProfile } from '../src/profile.js';
import { generateProfile, parsePackageJson, parsePyproject, parseRequirements, profileToYaml } from '../src/profileGen.js';
import { NOW } from './fixtures.js';

describe('manifest parsers', () => {
  it('parses package.json (skipping @types) and python manifests', () => {
    expect(parsePackageJson('{"dependencies":{"react":"19"},"devDependencies":{"@types/node":"1","vitest":"3"}}')).toEqual(['react', 'vitest']);
    expect(parsePackageJson('not json')).toEqual([]);
    expect(parseRequirements('fastapi==0.1\n# c\n-r base.txt\nhttpx>=0.2 # http\n')).toEqual(['fastapi', 'httpx']);
    expect(parsePyproject('[project]\ndependencies = ["httpx>=0.2", "pydantic"]\n')).toEqual(['httpx', 'pydantic']);
    expect(parsePyproject('[tool.poetry.dependencies]\npython = "^3.11"\nrequests = "*"\n')).toEqual(['requests']);
  });
});

describe('generateProfile', () => {
  it('builds projects from active, non-fork repos and derives interests', async () => {
    const repos = [
      { name: 'web', full_name: 'me/web', fork: false, archived: false, pushed_at: '2026-11-01T00:00:00Z', language: 'TypeScript', topics: ['react', 'pwa'] },
      { name: 'bot', full_name: 'me/bot', fork: false, archived: false, pushed_at: '2026-10-01T00:00:00Z', language: 'Python', topics: ['pwa'] },
      { name: 'old', full_name: 'me/old', fork: false, archived: false, pushed_at: '2020-01-01T00:00:00Z', language: 'Go', topics: [] },
      { name: 'forked', full_name: 'me/forked', fork: true, archived: false, pushed_at: '2026-11-01T00:00:00Z', language: 'C', topics: [] },
    ];
    const files: Record<string, string> = {
      'me/web/package.json': '{"dependencies":{"react":"19","express":"5"}}',
      'me/bot/requirements.txt': 'baileys-py\nhttpx\n',
    };
    const fetchFn = async (url: string): Promise<Response> => {
      if (url.includes('/users/me/repos')) return Response.json(repos);
      const m = /\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(url);
      const body = m ? files[`${m[1]}/${m[2]}`] : undefined;
      return body ? new Response(body) : new Response('nf', { status: 404 });
    };
    const { profile } = await generateProfile({ user: 'me', token: 't', fetchFn, now: NOW });
    expect(profile.projects?.map((p) => p.name)).toEqual(['web', 'bot']);
    expect(profile.projects?.[0]?.dependencies).toEqual(['react', 'express']);
    expect(profile.interests).toEqual(['pwa']);
    expect(profile.interests?.length).toBeLessThanOrEqual(15);
    expect(parseProfile(profileToYaml(profile, 'me'))).toEqual(profile);
  });
});
