import { describe, expect, it } from 'vitest';
import { extractNameCandidates, nameMatches } from '../src/names.js';

const CAPTION = `Comente "6JUXR" e eu te mando o link do repositório no seu direct.
Cê ainda paga o Google só pra ter um e-mail? Eu achei um repositório grátis e open source no GitHub sem pagar o Google Workspace nem nada da Microsoft.
Você sobe na sua própria conta da Cloudflare. No material eu te mando o link do Mailflare e a tabela de custos contra o Google Workspace.`;

describe('extractNameCandidates', () => {
  it('finds the tool name in a real "comment to get the link" caption', () => {
    const [first, ...rest] = extractNameCandidates([CAPTION], ['fabianocarvalhojr']);
    expect(first?.name).toBe('Mailflare');
    expect(rest.map((c) => c.name)).not.toContain('Google');
  });

  it('detects project-shaped names and boosts repeated mentions', () => {
    const out = extractNameCandidates(['testei o n8n e o OpenWebUI hoje', 'OpenWebUI na tela'], []);
    expect(out[0]?.name).toBe('OpenWebUI');
    expect(out.map((c) => c.name)).toContain('n8n');
  });

  it('does not turn lowercase words after trigger phrases into candidates', () => {
    expect(extractNameCandidates(['eu usa o celular e se chama assim'], [])).toEqual([]);
  });

  it('excludes the author handle and platforms', () => {
    expect(extractNameCandidates(['siga o DevGuy no GitHub e Cloudflare'], ['devguy'])).toEqual([]);
  });

  it('captures sentence-start names with descriptive verbs and CTA short-link slugs', () => {
    const happier = extractNameCandidates(['Happier lets you orchestrate 100+ coding agents.\nExplore it here: osp.fyi/happier'], []);
    expect(happier.map((c) => c.name.toLowerCase())).toContain('happier');

    const clipy = extractNameCandidates(['Clipy records your terminal sessions cleanly. It lets you share fast.'], []);
    expect(clipy.map((c) => c.name)).toContain('Clipy');
    expect(clipy.map((c) => c.name)).not.toContain('It');
  });
});

describe('nameMatches', () => {
  it('classifies exact and partial matches', () => {
    expect(nameMatches('Mailflare', 'mailflare')).toBe('exact');
    expect(nameMatches('Mailflare', 'mailflare-macos')).toBe('partial');
    expect(nameMatches('Mailflare', 'postal')).toBeNull();
  });
});
