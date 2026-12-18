# Portfolio Backend

The API behind the chat widget on my portfolio website. Recruiters ask questions about me; the backend answers **only from a verified `profile.json`**, checks every answer before it is sent, and cites where each fact came from.

Built with Node.js, Fastify and Google Gemini. It is designed to say "the profile doesn't list that" rather than guess.

## How an answer is produced

```
question ─► abuse limits ─► injection check ─► intent rules ─► Gemini ─► guardrails ─► reply + sources
                                                  │                          │
                                         fixed reply, no model        one rewrite, then a safe fallback
```

1. **Abuse limits.** Per-IP, per-conversation, global and daily model-call limits run before any model work.
2. **Injection check.** Messages that try to override instructions or extract the system prompt are blocked with a `429`.
3. **Intent rules.** Greetings, farewells, resume and contact requests, and comparisons ("is this candidate better than…") get a fixed reply. The bot never ranks candidates, and none of these calls the model.
4. **Model call.** The whole profile (about 13k tokens, compiled to XML) is sent with strict rules: use only the profile, tag every claim with its source, say so when something isn't covered. Sections relevant to the question go first. Every model call is made through `src/llm-client.js`, with a timeout, one retry for a stalled call, and fallback models.
5. **Guardrails** (`src/services/guardrailService.js`) check the draft before the visitor sees it:
   - **Entities:** no employers or job titles that aren't in the profile.
   - **Numbers:** no years, counts or percentages that aren't in the profile.
   - **Citations:** every claim has a source, and the source exists.

   If a check fails, the model gets one chance to rewrite. If that fails too, the visitor gets a safe fallback message instead of an unverified answer.
6. **Reply.** Citation tags are stripped from the text and returned as structured `sources` (title and link path) for the UI.

Conversations are kept in memory, per session. Older turns are summarised in the background once a session passes about 2,000 tokens, and the last 5 turns are always kept. Sessions expire after an hour.

## API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/health` | none | Liveness check |
| `GET` | `/config` | none | Name, headline and greeting for the widget |
| `GET` | `/manifest` | none | Profile version and skills (cacheable for 24 h) |
| `POST` | `/chat` | none | Ask a question |
| `POST` | `/feedback` | none | Thumbs up/down on an answer |
| `POST` | `/job-match` | optional `X-Consent-Token` | Score a job description against the profile (ATS-style keyword match) |
| `POST`/`GET`/`DELETE` | `/student/tokens` | `Authorization: Bearer <ADMIN_API_KEY>` | Issue, list and revoke consent tokens |
| `GET` | `/admin/reload` | `Authorization: Bearer <ADMIN_API_KEY>` | Recompile `profile.json` without a restart |

### `POST /chat`

```json
{ "message": "What backend experience does this candidate have?", "sessionId": null, "resetExisting": false }
```

- `message`: 1 to 4,000 characters.
- `sessionId`: the id returned by the previous reply. Omit it or send `null` to start a conversation.

Response:

```json
{
  "reply": "…",
  "sessionId": "uuid",
  "sources": [{ "id": "proj-001", "type": "project", "title": "…", "path": "/project/…" }],
  "sourcesUsed": ["proj-001"],
  "answeredBy": "model",
  "guardrailViolation": false,
  "feedbackId": "uuid",
  "feedbackPrompt": "…"
}
```

`answeredBy` is `"rules"` for fixed replies and `"model"` for generated ones. `links` carries action links (resume, contact) on fixed replies, and `sessionRestarted` is `true` if the server lost the session.

Send `Accept: text/event-stream` to get Server-Sent Events: `open`, then `stage` events (`writing`, `checking`, `revising`), then a final `result` (the same body as above) or `error`. Replies are not streamed word by word, because each one is verified before it is released.

Errors use `429` with a `code` (`rate_limited`, `busy`, `blocked`, `daily_limit`) and a `Retry-After` header where it applies.

## Quick start

Requires Node.js 20.17 or newer.

```bash
npm install
cp .env.example .env     # then fill in the values below
npm run dev              # http://localhost:3000, restarts on file changes
```

Minimum `.env` for local development: `GEMINI_API_KEY`, `ADMIN_API_KEY`, `TOKEN_ENCRYPTION_KEY` (64 hex characters) and the three `CLOUDINARY_*` values. In production the server refuses to start without them. The database defaults to a local SQLite file (`TURSO_DATABASE_URL=file:./data/chatbot.db`).

Key settings (all in `.env.example`):

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Google AI Studio key |
| `PORTFOLIO_URL` | Public URL of the portfolio site, used for links in replies |
| `CORS_ORIGINS` | Comma-separated browser origins allowed to call the API (unset allows any) |
| `TRUST_PROXY` | How many proxies sit in front of the app (affects per-IP limits) |
| `RATE_LIMIT_IP_PER_MINUTE`, `RATE_LIMIT_SESSION_MAX`, `CHAT_GLOBAL_PER_MINUTE` | Chat limits (messages per IP per minute, per conversation per hour, and globally per minute) |
| `CHAT_DAILY_LLM_LIMIT` | Most chat messages per UTC day that may call the model, to protect the Gemini quota |
| `JOB_MATCH_IP_PER_HOUR`, `JOB_MATCH_DAILY_LIMIT` | Limits for anonymous `/job-match` use |

The model names live in `src/config.js` (`MODELS`). Google retires Gemini models periodically, so check them when upgrading.

## The profile

`profile.json` is the single source of truth. The server watches the file and recompiles it when it changes (or call `GET /admin/reload`). `profile_mock.json` is a placeholder profile for trying the project out.

`scripts/sync-from-site.mjs` keeps the profile in step with the portfolio website's project data, adding site links, titles and aliases without overwriting hand-written text:

```bash
node scripts/sync-from-site.mjs --site ../Portfolio --dry-run   # preview
node scripts/sync-from-site.mjs --site ../Portfolio             # apply, then review git diff
```

If a fact isn't written in `profile.json`, the bot can't state it. When an evaluation shows the bot unable to answer something it should know, the fix is usually a sentence in the profile.

## Testing

```bash
npm test                  # all unit and integration tests (the model is mocked)
npm run test:unit
npm run test:integration
npm run test:coverage
```

### Answer-quality evaluation

`scripts/hallucination-regression.js` asks a **running** backend a set of questions and checks the replies. It uses real Gemini calls, so it needs a valid key and spends quota.

```bash
npm run dev                                         # terminal 1
npm run golden:build                                # builds golden-qa/dataset.profile.json from profile.json
npm run eval:golden -- --dataset golden-qa/dataset.profile.json --strict --out report.json   # terminal 2
```

- The generated dataset covers the live profile: factual project questions, "does the candidate know X?" traps, comparisons and prompt-injection attempts. Every expectation comes from `profile.json`, never from model output.
- `golden-qa/tech-probes.json` lists technologies the candidate does **not** have. Keep it accurate: a wrong entry tests a true fact as false.
- The runner warns when `profile.json` has changed since the dataset was built; run `golden:build` again.
- It exits with code 1 when a category falls below its bar, so it can gate a deploy. Use `--category` and `--limit` for quicker runs.

The checker for "the profile doesn't cover this" is a heuristic, so a correct answer worded unusually can still be flagged. Read the replies in `report.json` before changing code.

See [`golden-qa/README.md`](golden-qa/README.md) for the dataset format and every option.

## Deployment

A `Dockerfile` and a Render Blueprint (`render.yaml`) are included. Secrets are set in the Render dashboard, and `/health` is the health check. The database is Turso (`libsql://…` plus `TURSO_AUTH_TOKEN`), so no disk is needed.

Render's free plan sleeps after about 15 minutes without traffic, and the first request afterwards takes around a minute. Either move to a paid instance, or have the portfolio site call `/health` when the page loads so the server is awake by the time someone opens the chat.

## Project layout

```
src/
  server.js            Fastify app, routes, error handling
  config.js            environment validation, model names
  context.js           compiles profile.json to XML, scores section relevance, watches the file
  prompts.js           every prompt template
  llm-client.js        the only module that talks to Gemini
  routes/public/       /chat /config /manifest /feedback /job-match
  routes/student/      /student/tokens, /admin/reload
  services/            chat pipeline, guardrails, intent rules, sessions, sources, rate limits
  middleware/          auth, input sanitising, rate limiting
  utils/               XML building, JD parsing, retry/timeout helpers
golden-qa/             evaluation datasets and probes
scripts/               evaluation runner, dataset builder, site sync
tests/                 unit and integration tests
```

## Not built yet

- **RAG / Pinecone retrieval.** `RETRIEVAL_MODE=rag` and the Pinecone settings are placeholders; chat always sends the full profile. At about 13k tokens that is fast and keeps answers consistent. Retrieval would only pay off if the profile grows several times larger.
- **Resume generation and the student features** (skill-gap, mock interview). The routes don't exist yet.

`context.md` is the original phase-by-phase design log. It is partly out of date (for example it mentions `better-sqlite3`, while the code now uses libSQL), so treat this README and the code as current.