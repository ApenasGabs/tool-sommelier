import { describe, expect, it } from 'vitest';
import { digestReadme, sharedTerms, stripMarkdown } from '../src/readme.js';

const TABLE_README = `<img src="icon.png" alt="X" width="96" />

# Mailflare

A self-hosted alternative to Google Workspace: **custom domain email**, **calendar, Drive, booking** and **built-in AI agents**.

[![Deploy](https://img/button)](https://deploy)

## Screenshots

<table><tr><td>Inbox</td></tr></table>

## Features

| Feature | What you get |
| --- | --- |
| Email | Personal or shared mailboxes on your domain. |
| Calendar | Repeating events with time zones. |

## Deploy to Cloudflare

You need:

- A Cloudflare account.

Steps:

1. Click **Deploy to Cloudflare** above.
2. Add your \`CF_TOKEN\` when asked.
`;

const LIST_README = `# fast-tool

[![npm](https://img.shields.io/npm/v/x)](https://npm)

Fast tool does fast things for people who like speed and simplicity.

## Features
- **Fast**: really fast
- Simple API

## Installation

\`\`\`bash
# install it
npm install fast-tool
fast-tool init
\`\`\`
`;

describe('digestReadme', () => {
  it('handles html preamble, table features and numbered deploy steps', () => {
    const d = digestReadme(TABLE_README);
    expect(d.title).toBe('Mailflare');
    expect(d.intro).toContain('self-hosted alternative to Google Workspace: custom domain email');
    expect(d.features).toEqual(['Email: Personal or shared mailboxes on your domain.', 'Calendar: Repeating events with time zones.']);
    expect(d.gettingStarted).toEqual({ section: 'Deploy to Cloudflare', steps: ['Click Deploy to Cloudflare above.', 'Add your CF_TOKEN when asked.'] });
  });

  it('handles list features and code-block install', () => {
    const d = digestReadme(LIST_README);
    expect(d.intro).toBe('Fast tool does fast things for people who like speed and simplicity.');
    expect(d.features).toEqual(['Fast: really fast', 'Simple API']);
    expect(d.gettingStarted?.steps).toEqual(['npm install fast-tool', 'fast-tool init']);
  });

  it('returns nulls for empty readmes', () => {
    expect(digestReadme('')).toEqual({ title: null, intro: null, features: [], gettingStarted: null });
  });
});

describe('helpers', () => {
  it('strips markdown, html and badges', () => {
    expect(stripMarkdown('[![b](x)](y) **Bold** [link](z) `code` <b>tag</b>')).toBe('Bold link code tag');
  });

  it('finds shared vocabulary ignoring stopwords', () => {
    expect(sharedTerms('Calendar, Drive e Booking no seu Cloudflare', 'Calendar Drive Booking on Cloudflare for you').sort())
      .toEqual(['booking', 'calendar', 'cloudflare', 'drive']);
  });
});

describe('HTML/emoji-styled READMEs', () => {
  const HTML_README = [
    '<h1 align="center"><img src="assets/icon.png" width="64">&nbsp; Toolx: Making ALL Software Agent-Native</h1>',
    '',
    '<div align="center"><a href="https://x"><img src="https://img.shields.io/badge/x"></a></div>',
    '',
    '<p align="center">',
    '  <strong>Toolx: Making ALL Software Agent-Native</strong>',
    '</p>',
    '',
    '<p align="center">',
    "  <strong>Today's software serves humans. Toolx bridges the gap between AI agents and real software.</strong><br>",
    '</p>',
    '',
    '## 🤔 Why Toolx?',
    '',
    '• **Structured** - Text commands match LLM format',
    '',
    '· **Lightweight** - Minimal overhead, works everywhere',
    '',
    '– **Self-Describing** - --help flags document themselves',
    '',
    '## 🚀 Quick Start',
    '',
    '```bash',
    '# install',
    'pip install toolx',
    '```',
  ].join('\n');

  it('uses the HTML <h1> as title and skips intro paragraphs that repeat it', () => {
    const d = digestReadme(HTML_README);
    expect(d.title).toBe('Toolx: Making ALL Software Agent-Native');
    expect(d.intro).toBe("Today's software serves humans. Toolx bridges the gap between AI agents and real software.");
  });

  it('does not repeat the GitHub description as the intro', () => {
    const d = digestReadme(['# Toolx', '', 'A tool for agents.', '', 'Toolx turns any desktop app into a command line for AI agents.'].join('\n'), 'A tool for agents.');
    expect(d.intro).toBe('Toolx turns any desktop app into a command line for AI agents.');
  });

  it('reads •, · and – bullets as features', () => {
    expect(digestReadme(HTML_README).features).toEqual([
      'Structured - Text commands match LLM format',
      'Lightweight - Minimal overhead, works everywhere',
      'Self-Describing - --help flags document themselves',
    ]);
    expect(digestReadme(HTML_README).gettingStarted?.steps).toEqual(['pip install toolx']);
  });
});
