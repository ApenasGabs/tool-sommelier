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
