# 🍷 tool-sommelier

Saw a dev tool in a Reels or a post and wondered if it is worth your time? Send the link to the sommelier.
It finds the repository, checks whether the project is healthy or just hype, and tells you whether it fits **your** projects.

**Deterministic first.** Link detection, repository resolution, health/hype scoring, project fit and the verdict are all
regex, public APIs and explicit rules. It works fully **without any AI key**. (Optional AI for hard cases is on the roadmap.)

## What it evaluates

| Signal | Source |
|---|---|
| Repository behind the link | GitHub link, npm/PyPI registry metadata, or Reels caption (via `yt-dlp`) |
| Activity, releases, license, contributors, stars, docs | GitHub REST API → health score 0–100 |
| Hype flags (star explosions kept by one person, very new, no license, fork, archived) | rules in [`src/score.ts`](src/score.ts) |
| Fit with your projects (language, topics, dependencies) | your profile YAML → [`src/fit.ts`](src/fit.ts) |
| Verdict 🟢 worth trying / 🟡 caveats / 🔴 hype or abandoned | [`src/verdict.ts`](src/verdict.ts) |

Supported links: Instagram Reels/posts, GitHub repositories, npm packages, PyPI packages. A post can mention several tools (up to 5 are evaluated).
When a Reels caption has no link, specific hashtags are used as a search hint and the result is marked as a **best guess**.

## Quick start (CLI)

```bash
npm install && npm run build
GITHUB_TOKEN=... node dist/cli.js evaluate https://github.com/WhiskeySockets/Baileys --profile examples/profile.example.yml
node dist/cli.js evaluate https://www.npmjs.com/package/zod --json
```

Reels require [`yt-dlp`](https://github.com/yt-dlp/yt-dlp) on the `PATH` (Instagram often requires `YTDLP_COOKIES`).

## Your profile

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
`SOMMELIER_CONCURRENCY`, `SOMMELIER_LOCALE` (`pt-BR`/`en`), `SOMMELIER_PROFILE`, `GITHUB_TOKEN`, `YTDLP_PATH`, `YTDLP_COOKIES`.

## Integrations

The sommelier knows nothing about chat apps: any bot can call the API and forward `text`.
Example: a WhatsApp bot listens to a group, posts each Reels/GitHub link to `/evaluations` with
`metadata: { chatId, messageId }` and replies when the signed webhook arrives.

## Roadmap

- Transcription (`whisper.cpp`) and on-screen text OCR (`tesseract`) when the caption has no hints
- Optional LLM step (Gemini / Groq / Ollama) only for ambiguous tool names and a nicer summary
- Profile auto-generation from your GitHub repositories
- Persistent job store (SQLite)

## License

MIT
