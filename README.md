# 🍷 tool-sommelier

Saw a dev tool in a Reels or a post and wondered if it is worth your time? Send the link to the sommelier.
It finds the repository, checks whether the project is healthy or just hype, and tells you whether it fits **your** projects.

**Deterministic first.** Link detection, repository resolution, health/hype scoring, project fit and the verdict are all
regex, public APIs and explicit rules. It works fully **without any AI key**. An LLM is optional and is called only when
every deterministic step failed, just to pull tool names out of the post.

### What you get

For each tool: **what it is**, **main features**, **how to get started** (all extracted from the README, no AI),
the **repository link**, basic signals (stars, language, license, last push) and **how it was identified**.
Health verdict and project fit are optional (`SOMMELIER_SHOW_VERDICT=true` or `--verdict`).
With `SOMMELIER_LOCALE=pt-BR` the README excerpts are translated by a free translation API (see below), still without AI.

### How a Reels is resolved (cheapest first, stops at the first solid hit)

1. Links in the caption (GitHub, npm, PyPI) → high confidence
2. **Tool names in the caption** ("link do Mailflare", "a tool called X", CamelCase names) → GitHub search →
   homonyms are ranked by how much the README vocabulary overlaps with the post → high confidence when the name is exact
   and the README shares enough terms; the video is not even downloaded
3. Links **spoken** (local `whisper.cpp`) or **shown on screen** (`tesseract` OCR on frames)
4. Tool names in caption + transcript + OCR → same README cross-check
5. *(optional Tier-3)* For public HTTP(S) landing pages / SPAs (`BROWSER_USE_WORKER_URL`), calls `POST ${BROWSER_USE_WORKER_URL}/extract-page` only when earlier deterministic layers found no repository, feeding rendered `links` + `title` + `text` back into `detectLinks` / `extractNameCandidates` (with SSRF protection and strict respect for `blocked_hint`, never bypassing CAPTCHAs)
6. *(optional)* LLM extracts tool names → same cross-check → low confidence, marked `ia:`
7. Specific hashtags → GitHub search → low confidence

"Comment X and I'll DM you the link" posts usually still name the tool somewhere, and step 2/4 catch them.
Every step reports what was skipped (missing binary, no model, download blocked) instead of failing.

## What it evaluates

| Signal | Source |
|---|---|
| Repository behind the link | GitHub link, npm/PyPI registry metadata, or Reels caption (via `yt-dlp`) |
| Activity, releases, license, contributors, stars, docs | GitHub REST API → health score 0–100 |
| Hype flags (star explosions kept by one person, very new, no license, fork, archived) | rules in [`src/score.ts`](src/score.ts) |
| Fit with your projects (language, topics, dependencies) | your profile YAML → [`src/fit.ts`](src/fit.ts) |
| Verdict 🟢 worth trying / 🟡 caveats / 🔴 hype or abandoned | [`src/verdict.ts`](src/verdict.ts) |

Supported links: Instagram Reels/posts, GitHub repositories, npm packages, PyPI packages, and public HTTP(S) tool landing pages (when `BROWSER_USE_WORKER_URL` is configured). A post can mention several tools (up to 5 are evaluated).
When a Reels caption has no link, specific hashtags are used as a search hint and the result is marked as a **best guess**.

## Quick start (CLI)

```bash
npm install && npm run build
GITHUB_TOKEN=... node dist/cli.js evaluate https://github.com/WhiskeySockets/Baileys --profile examples/profile.example.yml
node dist/cli.js evaluate https://www.npmjs.com/package/zod --json
node dist/cli.js evaluate https://github.com/hieunc229/mailflare --verdict   # include health verdict + fit
```

Reels require [`yt-dlp`](https://github.com/yt-dlp/yt-dlp) on the `PATH` (Instagram often requires `YTDLP_COOKIES`).

## Your profile

Generate it from your public GitHub repositories (no AI, reads `package.json`, `requirements.txt`, `pyproject.toml`):

```bash
GITHUB_TOKEN=... node dist/cli.js profile generate --user <github-user> --months 12 --out profile.yml
```

Or write it by hand:

```yaml
interests: [self-hosted, automation]
projects:
  - name: my-web-app
    languages: [TypeScript]
    topics: [react, vite]
    dependencies: [react, express]
```

See [`examples/profile.example.yml`](examples/profile.example.yml). Without a profile only health/hype is judged.

## HTTP API (async: webhook **or** polling)

```bash
docker build -t tool-sommelier .
docker run -p 8790:8790 --env-file .env -v $PWD/profile.yml:/profile.yml -e SOMMELIER_PROFILE=/profile.yml tool-sommelier
```

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Liveness + queue stats (no auth) |
| `POST` | `/evaluations` | `{ "url": "...", "callbackUrl"?: "...", "metadata"?: {...} }` → `202 { id, status, statusUrl }` |
| `GET` | `/evaluations/:id` | `{ id, status: queued\|running\|done\|failed, result?, text?, error?, metadata? }` |

- **Polling:** call `GET /evaluations/:id` until `status` is `done` or `failed`.
- **Webhook:** pass `callbackUrl`; the same job object is `POST`ed when finished, with up to 3 attempts (exponential backoff).
  `metadata` is echoed back untouched, so bots can store e.g. the chat/message id to reply to.
- `text` is a ready-to-send message (WhatsApp/Telegram markdown), `result` is the structured data.
- Auth: set `SOMMELIER_API_TOKEN` and send `Authorization: Bearer <token>`.

### Verifying webhook signatures

When `SOMMELIER_WEBHOOK_SECRET` is set, every delivery carries `X-Sommelier-Signature: sha256=<hmac of raw body>`.

```js
import { verifySignature } from 'tool-sommelier';
if (!verifySignature(rawBody, req.headers['x-sommelier-signature'], process.env.SOMMELIER_WEBHOOK_SECRET)) {
  return res.status(401).end();
}
```

> ⚠️ Set `SOMMELIER_CALLBACK_ALLOWLIST` (comma-separated hostnames) whenever the API is reachable by others,
> otherwise any host can be used as a callback target.

## Configuration

See [`.env.example`](.env.example): `PORT`, `SOMMELIER_API_TOKEN`, `SOMMELIER_WEBHOOK_SECRET`, `SOMMELIER_CALLBACK_ALLOWLIST`,
`SOMMELIER_CONCURRENCY`, `SOMMELIER_LOCALE` (`pt-BR`/`en`), `SOMMELIER_PROFILE`, `GITHUB_TOKEN`, `YTDLP_PATH`, `YTDLP_COOKIES`,
`BROWSER_USE_WORKER_URL` (optional Tier-3 worker base URL exposing `POST /extract-page` for SPA landing pages), `BROWSER_USE_WORKER_TIMEOUT_MS`.

## Integrations

The sommelier knows nothing about chat apps: any bot can call the API and forward `text`.
Example: a WhatsApp bot listens to a group, posts each Reels/GitHub link to `/evaluations` with
`metadata: { chatId, messageId }` and replies when the signed webhook arrives.

## Optional LLM

| `SOMMELIER_LLM` | Needs |
|---|---|
| `none` (default) | nothing |
| `gemini` | `GEMINI_API_KEY` (key sent as header) |
| `groq` | `GROQ_API_KEY` |
| `ollama` | `OLLAMA_URL`, local and free |

When enabled, the LLM is used for two things only: tool names when every deterministic step failed, and a short
pt-BR "what it is / how it works" summary of the README. The post text is passed as untrusted data and the answer is strictly validated (short names and `owner/repo` only).

## Free translation (no AI)

Translation is a **delivery step, not part of the analysis**: the evaluation and the JSON `result` stay in the
original language, and only the excerpts the message will actually show (what it is, features, getting-started
steps) are translated, right before the text is sent. `--json` output is never translated. Install commands are never sent (`npm …`, `curl …`, `brew …` stay as they are), common section titles
(`Install`, `Usage`, `Quick start`…) are translated locally, and any failure or exhausted quota keeps the original text.

| `SOMMELIER_TRANSLATE` | Needs |
|---|---|
| `mymemory` (default) | nothing; optional `MYMEMORY_EMAIL` raises the free quota from ~5k to ~50k chars/day |
| `libretranslate` | `LIBRETRANSLATE_URL` (self-hosted recommended), optional `LIBRETRANSLATE_API_KEY` |
| `none` | disables translation |

Skipped when `SOMMELIER_LOCALE=en` or when the LLM summary is available. Messages say `🌐 … tradução automática` when translated.

## Docker image

Ships `yt-dlp`, `ffmpeg`, `tesseract` (eng+por) and a static `whisper-cli` with the multilingual `base` model
(`--build-arg WHISPER_MODEL=tiny` for a smaller image). Instagram usually works without cookies; if downloads start failing,
export cookies and set `YTDLP_COOKIES`.

## Roadmap

- Persistent job store (SQLite)
- Optional LLM-written summary on top of the deterministic verdict

## License

MIT
