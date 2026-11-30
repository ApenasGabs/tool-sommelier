# 🍷 tool-sommelier

Saw a dev tool in a Reels or a post and wondered if it is worth your time? Send the link to the sommelier.
It finds the repository, checks whether the project is healthy or just hype, and tells you whether it fits **your** projects.

**Deterministic first.** Link detection, repository resolution, health/hype scoring, project fit and the verdict are all
regex, public APIs and explicit rules. It works fully **without any AI key**. An LLM is optional and is called only when
every deterministic step failed, just to pull tool names out of the post.

### How a Reels is resolved (stops at the first hit)

1. Links in the caption (GitHub, npm, PyPI) → high confidence
2. Links **spoken** (local `whisper.cpp`) or **shown on screen** (`tesseract` OCR on frames) → high confidence
3. *(optional)* LLM extracts up to 3 tool names from caption + transcript + OCR → GitHub search → low confidence
4. Specific hashtags → GitHub search → low confidence

Every step reports what was skipped (missing binary, no model, download blocked) instead of failing.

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
`SOMMELIER_CONCURRENCY`, `SOMMELIER_LOCALE` (`pt-BR`/`en`), `SOMMELIER_PROFILE`, `GITHUB_TOKEN`, `YTDLP_PATH`, `YTDLP_COOKIES`.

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

The post text is passed as untrusted data and the answer is strictly validated (short names and `owner/repo` only).

## Docker image

Ships `yt-dlp`, `ffmpeg`, `tesseract` (eng+por) and a static `whisper-cli` with the multilingual `base` model
(`--build-arg WHISPER_MODEL=tiny` for a smaller image). Instagram usually works without cookies; if downloads start failing,
export cookies and set `YTDLP_COOKIES`.

## Roadmap

- Persistent job store (SQLite)
- Optional LLM-written summary on top of the deterministic verdict

## License

MIT
