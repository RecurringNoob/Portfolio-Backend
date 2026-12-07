# Context & System Memory — Personal Portfolio Chatbot

## 0. Phase Tracker
- **Current Active Phase:** Phase 3 — Portfolio API ✅ COMPLETE
- **Phase Progress:**
  - [x] Phase 1 — Foundation + Golden Dataset
  - [x] Phase 2 — Guardrails & Chat
  - [x] Phase 3 — Portfolio API
  - [ ] Phase 4 — Resume Generation
  - [ ] Phase 5 — Student Features
  - [ ] Phase 6 — RAG Mode with Pinecone
  - [ ] Phase 7 — Polish & Buffer

---

## 1. Progress Summary

**Just completed:** Phase 3 — Portfolio API

**All working features (Phase 1 + 2 + 3):**
- Node.js v20.17.0 + Fastify + Zod type provider (`fastify-type-provider-zod`)
- `profile.json` schema in place (replace Alex Johnson placeholder with real data)
- `llm-client.js` — ALL Gemini calls routed through here (no direct SDK imports elsewhere)
- `context.js` — profile XML compiler, relevance scorer, `.profile.version`, chokidar watcher
- `prompts.js` — all 10 LLM prompt templates (A.1–A.10), pure functions, no side effects
- `session.js` — in-memory session Map, `isProcessing` concurrency lock, TTL cleanup (1hr)
- `db.js` — SQLite singleton (better-sqlite3), WAL mode, `tokens` + `rate_limits` + `feedback` tables
- `middleware/auth.js` — admin key (timing-safe) + consent token (full SQLite validation in Phase 3)
- `middleware/sanitize.js` — 12-pattern injection detection + XML sandboxing utility
- `middleware/ratelimit.js` — SQLite-backed sliding-window rate limiter (token-based)
- `services/sessionService.js` — session lifecycle, summarization at 2,000 tokens (keeps last 5 turns)
- `services/guardrailService.js` — 3-layer guardrail (entity/numeric/citation) + fallback builder
- `services/chatService.js` — intent → large-body guard → context → LLM → guardrail → session
- `services/tokenService.js` — issue, validate, revoke, incrementUses, list
- `services/rateLimitService.js` — fixed-window rate limiting with SQLite UPSERT
- `services/feedbackService.js` — record thumbs signals, aggregate stats
- `utils/jdParser.js` — two-pass LLM JD extraction + ATS scoring + in-memory 24h cache
- Routes: `GET /health`, `GET /config`, `GET /manifest`, `POST /chat`, `POST /job-match`, `POST /feedback`
- Admin routes: `POST|DELETE|GET /student/tokens`, `GET /admin/reload`
- Unit + integration tests: utilities, context, guardrail, chat, session concurrency, token auth
- `Dockerfile` — Node 20.17.0-slim + Typst binary
- `render.yaml` — Render Blueprint with disk mount for SQLite

---

## 2. Current File Structure

```bash
d:\Portfolio-backend\
├── .env
├── .env.example
├── .gitignore
├── .profile.version            ← auto-generated on first initContext() call
├── Dockerfile
├── context.md                  ← this file
├── jest.setup.js
├── package.json
├── profile.json
├── render.yaml
├── golden-qa/
│   ├── dataset.json            ← 100 Q&A pairs (Phase 1 artifact)
│   └── README.md
├── src/
│   ├── config.js               ← Zod env validation (all phases)
│   ├── context.js              ← XML compiler + relevance scorer + chokidar watcher
│   ├── db.js                   ← SQLite singleton (better-sqlite3) + WAL + 3-table migration
│   ├── llm-client.js           ← LLM abstraction (ONLY file that imports @google/generative-ai)
│   ├── prompts.js              ← ALL 10 prompt templates (A.1–A.10)
│   ├── session.js              ← in-memory store + concurrency lock + TTL cleanup
│   ├── server.js               ← Fastify — all routes, Zod provider, sanitize hook, db init
│   ├── middleware/
│   │   ├── auth.js             ← adminAuthMiddleware + consentTokenMiddleware (full SQLite validation)
│   │   ├── ratelimit.js        ← tokenRateLimitMiddleware → rateLimitService → 429
│   │   └── sanitize.js         ← injection detection + sandboxUserInput()
│   ├── routes/
│   │   ├── public/
│   │   │   ├── chat.js         ← POST /chat
│   │   │   ├── config.js       ← GET /config
│   │   │   ├── feedback.js     ← POST /feedback
│   │   │   ├── jobMatch.js     ← POST /job-match
│   │   │   └── manifest.js     ← GET /manifest
│   │   └── student/
│   │       ├── admin.js        ← GET /admin/reload
│   │       └── tokens.js       ← POST|DELETE|GET /student/tokens
│   ├── schemas/
│   │   ├── admin.js
│   │   ├── chat.js             ← ChatRequestSchema
│   │   ├── common.js           ← SessionIdSchema, UuidSchema, MessageSchema
│   │   ├── config.js           ← ConfigResponseSchema + ManifestResponseSchema
│   │   ├── feedback.js         ← FeedbackRequestSchema
│   │   ├── jobMatch.js         ← JobMatchRequestSchema + JobMatchResponseSchema
│   │   └── token.js            ← CreateTokenSchema + TokenResponseSchema
│   ├── services/
│   │   ├── chatService.js      ← pipeline: intent → large-body → context → LLM → guardrail
│   │   ├── feedbackService.js  ← recordFeedback, getFeedbackStats
│   │   ├── guardrailService.js ← 3-layer guardrail + orchestrator
│   │   ├── rateLimitService.js ← SQLite fixed-window checkAndRecord
│   │   ├── sessionService.js   ← session lifecycle + summarization + withSessionLock
│   │   └── tokenService.js     ← issueToken, validateToken, revokeToken, incrementUses, listTokens
│   └── utils/
│       ├── coldStart.js        ← isColdStartPeriod() (extracted from server.js)
│       ├── date.js
│       ├── hash.js
│       ├── jdParser.js         ← two-pass LLM JD extraction + ATS scoring + in-memory cache
│       ├── relevance.js
│       ├── text.js
│       └── xml.js
├── data/
│   └── chatbot.db              ← SQLite DB (gitignored, created at runtime)
└── tests/
    ├── fixtures/
    │   ├── profile-full.json
    │   ├── profile-minimal.json
    │   └── sample-jd.txt       ← sample job description for /job-match tests
    ├── integration/
    │   ├── chat-routes.test.js
    │   ├── session-concurrency.test.js
    │   └── token-auth.test.js  ← Phase 3 token lifecycle + rate limit + route tests
    └── unit/
        ├── context.test.js
        ├── services/
        │   └── guardrail.test.js
        └── utils/
            ├── hash.test.js
            ├── relevance.test.js
            ├── text.test.js
            └── xml.test.js
```

---

## 3. Environment & Runtime State

**Required env vars (see `.env.example`):**

| Variable | Required | Default |
|---|---|---|
| `PORT` | No | `3000` |
| `NODE_ENV` | No | `development` |
| `ADMIN_API_KEY` | Yes (prod) | test default in `jest.setup.js` |
| `GEMINI_API_KEY` | Yes (prod) | test default |
| `LLM_PROVIDER` | No | `gemini` |
| `RETRIEVAL_MODE` | No | `full_context` |
| `CLOUDINARY_CLOUD_NAME` | Yes (prod) | test default |
| `CLOUDINARY_API_KEY` | Yes (prod) | test default |
| `CLOUDINARY_API_SECRET` | Yes (prod) | test default |
| `DATABASE_PATH` | No | `./data/chatbot.db` |
| `TOKEN_ENCRYPTION_KEY` | No | — (Phase 7) |
| `COLD_START_WINDOW_SECONDS` | No | `30` |
| `RELEVANCE_THRESHOLD` | No | `0.2` |

**Run commands:**
```bash
npm install                    # install all dependencies (includes compromise, franc-min, better-sqlite3)
npm run dev                    # development (--env-file=.env + node --watch)
npm start                      # production (env injected by Render/Docker)
npm test                       # all tests (Jest ESM, --experimental-vm-modules)
npm run test:unit              # unit tests only
npm run test:integration       # integration tests only
```

**Manual smoke tests (after `npm run dev`):**
```bash
# Chat (dev — no token required)
curl -X POST http://localhost:3000/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "Does this candidate know Node.js?", "sessionId": null}'

# Issue a token
curl -X POST http://localhost:3000/student/tokens \
  -H "Authorization: Bearer <ADMIN_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"label": "Test recruiter", "ttlHours": 1}'

# Job match (use tokenId from above)
curl -X POST http://localhost:3000/job-match \
  -H "Content-Type: application/json" \
  -H "X-Consent-Token: tkn_<id>" \
  -d '{"jobDescription": "Backend engineer with Node.js, PostgreSQL, Docker."}'

# Config + Manifest (no auth)
curl http://localhost:3000/config
curl http://localhost:3000/manifest
```

---


## 4. API Contracts (Frontend Reference)

> **Base URL (local):** `http://localhost:3000`
> **Base URL (prod):** Set by `RENDER_URL` env var on deployment

### Global Notes

| Header | Required on | Value |
|---|---|---|
| `Content-Type` | All `POST` | `application/json` |
| `X-Consent-Token` | optional on `/job-match` | Token ID (`tkn_<uuid>`) issued via `POST /student/tokens`. Without it, `/job-match` is anonymous and limited per IP (see below). **When sent it is always validated**, and then the token's own limit applies. `/chat` and `/feedback` need no token. |
| `Authorization` | `/student/*`, `/admin/*` | `Bearer <ADMIN_API_KEY>` |

**Standard error envelope (all non-2xx):**
```json
{ "error": "Human-readable message" }
```

**Validation errors (400):**
```json
{ "error": "Validation Error", "message": "field: reason" }
```

---

### Public Routes (no admin auth)

---

#### `GET /health`
Health check — always available, no auth, no cold-start guard.

```bash
curl http://localhost:3000/health
```
**Response 200:**
```json
{ "status": "ok", "uptime": 42.3 }
```

---

#### `GET /config`
Returns chatbot widget configuration from `profile.json`. No auth required.
Safe to call before showing the widget UI.

```bash
curl http://localhost:3000/config
```
**Response 200:**
```json
{
  "name":     "Alex Johnson",
  "headline": "Full Stack Developer",
  "greeting": "Hi! I'm here to answer your questions about Alex Johnson.",
  "theme":    { "primaryColor": "#6366f1" }
}
```

---

#### `GET /manifest`
Cacheable profile manifest for CDN pre-warming and version change detection.
Sets `Cache-Control: public, max-age=86400`.

```bash
curl http://localhost:3000/manifest
```
**Response 200:**
```json
{
  "profileVersion": "cf0e5ed3",
  "name":           "Alex Johnson",
  "skills":         ["Node.js", "Redis", "MongoDB", "Python"],
  "projectCount":   3,
  "lastUpdated":    "2025-04-11T14:00:00.000Z"
}
```
> Use `profileVersion` to detect stale cached state client-side.

---

#### `POST /chat`
Core recruiter-facing chat endpoint. Public: abuse is limited by `services/chatLimiter.js`, not by tokens.

**Limits (in order):** global per minute (`CHAT_GLOBAL_PER_MINUTE`), per IP per minute (`RATE_LIMIT_IP_PER_MINUTE`), per session per hour (`RATE_LIMIT_SESSION_MAX`), and a daily budget of model calls (`CHAT_DAILY_LLM_LIMIT`; fixed replies are free).

**Request:**
```json
{
  "message":       "Does this candidate know Node.js?",
  "sessionId":     "550e8400-e29b-41d4-a716-446655440000",
  "resetExisting": false
}
```
| Field | Type | Required | Notes |
|---|---|---|---|
| `message` | `string` | ✅ | 1–4000 characters |
| `sessionId` | `uuid \| null` | ✗ | `null` starts a new session |
| `resetExisting` | `boolean` | ✗ | `true` discards the existing session and starts fresh |

**Response 200:**
```json
{
  "reply":              "Yes, Alex has strong Node.js experience from CampusChat.",
  "sessionId":          "550e8400-e29b-41d4-a716-446655440000",
  "sourcesUsed":        ["proj-001"],
  "sources":            [{ "id": "proj-001", "type": "project", "title": "Campus Chat", "path": "/project/webrtc-platform" }],
  "links":              [],
  "feedbackPrompt":     "Was this helpful?",
  "feedbackId":         "7b8d3f1a-aa4c-4b3e-8c22-1234567890ab",
  "guardrailViolation": false,
  "sessionRestarted":   false,
  "answeredBy":         "model",
  "suggestion":         null
}
```
| Field | Type | Notes |
|---|---|---|
| `reply` | `string` | Guardrail-verified answer, citation tags already removed |
| `sessionId` | `uuid` | Persist this and pass back in subsequent turns |
| `sourcesUsed` | `string[]` | Citation IDs referenced in the answer |
| `sources` | `object[]` | The same citations as `{ id, type, title, path }`, ready to render as links |
| `links` | `object[]` | Action links (`{ label, path?, url? }`): resume, contact section, GitHub |
| `feedbackId` | `uuid` | Pass to `POST /feedback` when the visitor rates the reply |
| `guardrailViolation` | `boolean` | `true` means a safe fallback was used because the answer could not be verified |
| `sessionRestarted` | `boolean` | `true` when the `sessionId` you sent was unknown (server restart, expiry): earlier context is gone |
| `answeredBy` | `'rules' \| 'model'` | `rules` = fixed reply (greeting, resume, contact, comparison block); only `model` answers need a rating |
| `suggestion` | `'job_match' \| null` | A tool the UI may offer next |

**Streaming (optional).** Send `Accept: text/event-stream` and the response is Server-Sent Events: `stage` events (`{"stage":"reading"|"writing"|"checking"|"revising"}`) while the answer is written and fact-checked, then one `result` event (the JSON body above) or one `error` event (`{ status, error, code, retryAfter? }`). Only progress is streamed, never a partial answer, because the guardrails need the complete text. Requests refused before the pipeline starts (validation, rate limits, injection guard) are always plain JSON with the right status code.

**Error responses.** Every error body has a machine-readable `code`; `error` is written for visitors only for the `429` cases.

| Status | `code` | Cause |
|---|---|---|
| `400` | `validation` | Invalid `message` (empty / too long) or malformed `sessionId` |
| `429` | `rate_limited` (+ `reason`: `global` \| `ip` \| `session`, `retryAfter` seconds) | A request limit was hit. `Retry-After` header is set |
| `429` | `daily_limit` (+ `retryAfter`) | The day's model budget is spent. Fixed replies still work |
| `429` | `busy` | The session is still processing another request |
| `429` | `blocked` | Prompt-injection guard. No model call was made |
| `500` | `server_error` | The model failed or something unexpected broke |
| `503` | | Cold-start window, if `COLD_START_WINDOW_SECONDS` is set |

```bash
curl -X POST http://localhost:3000/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "What projects has this candidate built?", "sessionId": null}'

# Progress events + result
curl -N -X POST http://localhost:3000/chat \
  -H "Content-Type: application/json" -H "Accept: text/event-stream" \
  -d '{"message": "What projects has this candidate built?"}'
```

---

#### `POST /job-match`
Parses a job description and scores the candidate's profile against it.
Results are cached by JD hash (24h) — repeat submissions of identical JDs are free.

**Access:** two ways in.
- *With* `X-Consent-Token`: validated, then 10 requests / 24 hours per token.
- *Without* a token (what the portfolio's chat widget does): `JOB_MATCH_IP_PER_HOUR` analyses per IP per hour, and `JOB_MATCH_DAILY_LIMIT` uncached model runs per UTC day (cached repeats are free). Over a limit: `429` with `code` `rate_limited` or `daily_limit` and `retryAfter` seconds.

`role` (optional) is the visitor's own name for the job; it is used in the summary when the model could not infer one. The summary describes the candidate's fit for a recruiter; a failed extraction (no requirements found) is reported as such and is not cached.

**Cold-start:** Returns `503`

**Request:**
```json
{
  "jobDescription": "We are looking for a Backend Engineer with Node.js and PostgreSQL...",
  "role":           "Backend Engineer"
}
```
| Field | Type | Required | Notes |
|---|---|---|---|
| `jobDescription` | `string` | ✅ | 50–15,000 characters |
| `role` | `string` | ✗ | Used in the recommendation string |

**Response 200:**
```json
{
  "atsScore":        0.75,
  "matchedKeywords": ["node.js", "postgresql", "rest"],
  "missingKeywords": ["kubernetes", "graphql"],
  "recommendation":  "Moderate match for Backend Engineer. Key gaps: kubernetes, graphql.",
  "cached":          false,
  "jdHash":          "a3f8c1d2e4b5..."
}
```
| Field | Type | Notes |
|---|---|---|
| `atsScore` | `number` | 0.0–1.0 (multiply × 100 for percentage) |
| `matchedKeywords` | `string[]` | Profile skills matching the JD |
| `missingKeywords` | `string[]` | JD requirements not found in profile |
| `recommendation` | `string` | Human-readable fit summary |
| `cached` | `boolean` | `true` = result from cache (no LLM call made) |
| `jdHash` | `string` | SHA-256 of the JD — use as cache key on frontend too |

```bash
curl -X POST http://localhost:3000/job-match \
  -H "Content-Type: application/json" \
  -H "X-Consent-Token: tkn_<id>" \
  -d '{"jobDescription": "Backend engineer with Node.js, PostgreSQL, Docker. Nice to have Redis."}'
```

---

#### `POST /feedback`
Records a thumbs-up or thumbs-down signal for a chat reply.

**Rate limit:** `FEEDBACK_IP_PER_HOUR` ratings per IP per hour (`429`, `code: rate_limited`)
**Auth:** none. A reply holds one vote: sending another signal for the same `feedbackId` changes it (`updated: true`) instead of adding a row.

**Request:**
```json
{
  "feedbackId": "7b8d3f1a-aa4c-4b3e-8c22-1234567890ab",
  "sessionId":  "550e8400-e29b-41d4-a716-446655440000",
  "signal":     "thumbs_up"
}
```
| Field | Type | Required | Notes |
|---|---|---|---|
| `feedbackId` | `uuid` | ✅ | From the `/chat` response |
| `sessionId` | `uuid` | ✗ | Optional — attach for analytics |
| `signal` | `"thumbs_up" \| "thumbs_down"` | ✅ | |

**Response 200:**
```json
{ "recorded": true, "id": "uuid" }
```

```bash
curl -X POST http://localhost:3000/feedback \
  -H "Content-Type: application/json" \
  -d '{"feedbackId":"7b8d3f1a-...","signal":"thumbs_up"}'
```

---

### Admin Routes (Bearer token required)

> All admin routes require: `Authorization: Bearer <ADMIN_API_KEY>`

---

#### `POST /student/tokens` — Issue token
Creates a consent token to share with a recruiter.

**Request:**
```json
{
  "label":          "Google Recruiter — SWE Role",
  "company":        "Google",
  "companyContext": "Mid-level SWE position, London office.",
  "fieldOverrides": { "includeGpa": true },
  "maxUses":        50,
  "ttlHours":       72
}
```
| Field | Type | Default | Notes |
|---|---|---|---|
| `label` | `string` | — | Human note for yourself |
| `company` | `string` | `""` | Injected into LLM system prompt |
| `companyContext` | `string` | `""` | Extra context for LLM (e.g. role details) |
| `fieldOverrides` | `object` | `{}` | Override `defaultSharePreferences` in profile |
| `maxUses` | `number` | `100` | Max /chat turns before token expires |
| `ttlHours` | `number` | `72` | Token lifetime (1–720 hours) |

**Response 201:**
```json
{
  "tokenId":   "tkn_550e8400-e29b-41d4-a716-446655440000",
  "label":     "Google Recruiter — SWE Role",
  "expiresAt": "2025-04-14T07:00:00.000Z",
  "maxUses":   50,
  "usesCount": 0
}
```
> Give `tokenId` to the recruiter. They set it as `X-Consent-Token` in the widget.

---

#### `DELETE /student/tokens/:tokenId` — Revoke token
Soft-revokes a token. Immediately invalidates all future requests using it.

```bash
curl -X DELETE http://localhost:3000/student/tokens/tkn_550e8400-... \
  -H "Authorization: Bearer <ADMIN_API_KEY>"
```
**Response 204:** (no body)
**Response 404:** Token not found or already revoked

---

#### `GET /student/tokens` — List active tokens
Returns all non-revoked, non-expired tokens.

**Response 200:**
```json
[
  {
    "id":         "tkn_550e8400-....",
    "label":      "Google Recruiter",
    "company":    "Google",
    "uses_count": 12,
    "max_uses":   50,
    "expires_at": 1744617600000,
    "created_at": 1744358400000
  }
]
```

---

#### `GET /admin/reload` — Force profile recompile
Recompiles `profile.json` without a server restart.
Use after editing profile.json directly on the Render disk.

```bash
curl http://localhost:3000/admin/reload \
  -H "Authorization: Bearer <ADMIN_API_KEY>"
```
**Response 200:**
```json
{
  "profileVersion": "cf0e5ed3",
  "recompiledAt":   "2025-04-11T13:30:00.000Z"
}
```

---

### Response Status Code Reference

| Code | Meaning | When |
|---|---|---|
| `200` | OK | Successful GET or POST |
| `201` | Created | Token issued |
| `204` | No Content | Token revoked |
| `400` | Bad Request | Zod validation failure |
| `401` | Unauthorized | Missing/invalid/expired/revoked token or API key |
| `404` | Not Found | Unknown tokenId on DELETE |
| `429` | Too Many Requests | Rate limit, concurrency lock, or injection detected |
| `500` | Server Error | LLM failure, recompile failure |
| `503` | Service Unavailable | Cold-start window |

---

### Typical Frontend Widget Flow

```
1. GET  /config          → Display name, greeting, theme
2. GET  /manifest        → Cache profileVersion for change detection
3. POST /student/tokens  → (admin, one-time) issue token, share tkn_ ID with recruiter
4. POST /chat            → First turn (sessionId: null) → save returned sessionId
5. POST /chat            → Subsequent turns (pass sessionId back)
6. POST /feedback        → After each reply, user clicks 👍/👎
7. POST /job-match       → On "Analyse JD" button click
```



---

## 5. Key Data Structures

### profile.json schema (top-level keys)
```json
{
  "name": "string",
  "headline": "string",
  "education": { "degree", "institution", "duration", "gpa" },
  "skills": ["string"],
  "projects": [{ "id", "title", "description", "tech", "impact", "role", "repoUrl", "period", "starBullets" }],
  "experience": [{ "id", "title", "company", "duration", "description", "tech", "starBullets" }],
  "achievements": ["string"],
  "links": { "github", "linkedin", "portfolio" },
  "preferences": { "targetRoles", "targetIndustries", "openToRelocation" },
  "defaultSharePreferences": { "includeGpa", "includeEmail", "includePhone" }
}
```

`starBullets` are sent to the model as `<highlights>` under each project and role (`utils/xml.js`), so questions about *what exactly was done* can be answered from them. This adds roughly 1,900 tokens to every question for the current profile. Fields that are not sent: `slug`, `siteTitle` (the site title is matched through `aliases`).

```

### Session Object Shape
```js
{
  sessionId:    'uuid',
  turns:        [{ role: 'user'|'assistant'|'summary', content: string, timestamp: number }],
  tokenCount:   number,
  isProcessing: boolean,   // concurrency lock
  createdAt:    number,    // epoch ms
  lastActiveAt: number,    // epoch ms — used by TTL eviction
}
```

### XML Context Prompt Layout
```
<most_relevant>{sections scoring >= RELEVANCE_THRESHOLD, sorted desc}</most_relevant>
<full_profile>{all sections in standard order}</full_profile>
<company_context>[UNTRUSTED] {sandboxed company context}</company_context>
<conversation_history>{formatted session turns}</conversation_history>
<user_query>[UNTRUSTED] {sandboxed user message}</user_query>
```

### Valid Citation IDs
```
[proj-xxx]    — project IDs from profile.projects[].id
[exp-xxx]     — experience IDs from profile.experience[].id
[achievement] — achievements array
[basic_info]  — name, education, links
[skills]      — skills array
```

### Active Zod Schemas
- `src/config.js` — env var schema
- `src/schemas/common.js` — `SessionIdSchema`, `UuidSchema`, `MessageSchema`
- `src/schemas/chat.js` — `ChatRequestSchema`
- `src/schemas/admin.js` — `AdminAuthHeaderSchema`
- `src/schemas/token.js` — `CreateTokenSchema`, `TokenResponseSchema`
- `src/schemas/jobMatch.js` — `JobMatchRequestSchema`, `JobMatchResponseSchema`
- `src/schemas/feedback.js` — `FeedbackRequestSchema`, `FeedbackResponseSchema`
- `src/schemas/config.js` — `ConfigResponseSchema`, `ManifestResponseSchema`

### SQLite Tables
```sql
tokens      (id, label, company, company_context, field_overrides JSON, uses_count,
             max_uses, expires_at, created_at, revoked_at)
rate_limits (token_id, endpoint, window_start, request_count)  ← PK (token_id, endpoint)
feedback    (id, feedback_id, session_id, signal INT, created_at)
```

---

## 6. Dependency Map

| File | Imports From |
|---|---|
| `src/server.js` | `fastify-type-provider-zod`, `config.js`, `middleware/sanitize.js`, all route files, `session.js`, `context.js` (dynamic), `db.js` (dynamic) |
| `src/routes/public/chat.js` | `services/chatService.js`, `schemas/chat.js`, `utils/coldStart.js`, `middleware/auth.js` |
| `src/routes/public/config.js` | `context.js` |
| `src/routes/public/manifest.js` | `context.js` |
| `src/routes/public/feedback.js` | `schemas/feedback.js`, `middleware/auth.js`, `services/feedbackService.js` |
| `src/routes/public/jobMatch.js` | `schemas/jobMatch.js`, `middleware/auth.js`, `middleware/ratelimit.js`, `utils/coldStart.js`, `context.js`, `utils/jdParser.js` |
| `src/routes/student/tokens.js` | `schemas/token.js`, `middleware/auth.js`, `services/tokenService.js` |
| `src/routes/student/admin.js` | `middleware/auth.js`, `context.js` |
| `src/services/chatService.js` | `llm-client.js`, `config.js`, `context.js`, `sessionService.js`, `guardrailService.js`, `prompts.js`, `middleware/sanitize.js`, `utils/text.js` |
| `src/services/guardrailService.js` | `compromise`, `llm-client.js`, `config.js`, `prompts.js` |
| `src/services/sessionService.js` | `session.js`, `llm-client.js`, `config.js`, `prompts.js`, `utils/text.js` |
| `src/services/tokenService.js` | `db.js`, `crypto` |
| `src/services/rateLimitService.js` | `db.js`, `config.js` |
| `src/services/feedbackService.js` | `db.js`, `crypto` |
| `src/middleware/auth.js` | `crypto`, `config.js`, `services/tokenService.js` |
| `src/middleware/ratelimit.js` | `services/rateLimitService.js` |
| `src/middleware/sanitize.js` | `utils/xml.js` |
| `src/utils/jdParser.js` | `llm-client.js`, `config.js`, `utils/hash.js`, `utils/text.js` |
| `src/db.js` | `better-sqlite3`, `fs`, `path`, `config.js` |
| `src/context.js` | `utils/xml.js`, `utils/relevance.js`, `utils/hash.js`, `config.js`, `chokidar` |
| `src/llm-client.js` | `@google/generative-ai` (**only file that imports this**) |
| `src/utils/coldStart.js` | — (pure) |
| `src/config.js` | `zod` |
| `src/utils/xml.js` | — (pure) |
| `src/utils/relevance.js` | — (pure) |
| `src/utils/hash.js` | `crypto`, `fs/promises` |
| `src/utils/text.js` | — (pure) |
| `src/utils/date.js` | — (pure) |
| `src/session.js` | `crypto` |

---

## 7. Micro-Decisions & Constraints

- **ESM everywhere** — `"type": "module"`, all imports use `.js` extension.
- **Jest + ESM** — `node --experimental-vm-modules`. `jest.setup.js` sets mock env vars via `setupFiles`. Integration tests use `jest.unstable_mockModule` for ESM-safe mocking.
- **`llm-client.js` is the ONLY `@google/generative-ai` importer** — all others call `llm.generate()` / `llm.generateStream()`.
- **Zod type provider** — `serializerCompiler` + `validatorCompiler` from `fastify-type-provider-zod` (unscoped package, not `@fastify/`) registered in `server.js`.
- **`isColdStartPeriod()` lives in `utils/coldStart.js`** — extracted from `server.js` to break the `server.js → routes → server.js` circular dependency.
- **`releaseLock()` takes `sessionId` (not session object)** — ensures call release on the current Map reference, not a stale copy from before `Object.assign`.
- **Layer 2 (numeric guardrail) skips when Layer 1 fails** — avoids paying LLM cost for obviously bad answers.
- **Layer 2 strips citation brackets before number extraction** — prevents `001` in `[exp-001]` from being treated as a numeric claim.
- **Layer 2 capped at 5 numbers per response** — prevents runaway LLM calls.
- **1 guardrail retry max** — on second violation, suppress and set `guardrailViolation: true`.
- **Streaming + guardrail** — `generateStream()` accumulates full response; guardrail runs before returning to client (no true SSE in Phase 3).
- **`consentTokenMiddleware` — dev bypass, prod enforced** — no `X-Consent-Token` in dev allows `npm run dev` without issuing a token. Token present in any env → full SQLite validation.
- **Rate limiter uses fixed-window UPSERT** — single SQLite row per `(token_id, endpoint)`; window resets when `window_start + windowMs < now`. Atomic via `db.transaction()`.
- **Token IDs are plain UUIDs** with `tkn_` prefix — AES-256-GCM encryption deferred to Phase 7.
- **JD cache key = `sha256(jd) + profileVersion`** — automatically invalidated when `profile.json` changes.
- **Large-body auto-routing at 1500 tokens** — messages over 1500 tokens in `/chat` are redirected to `/job-match` without calling the primary LLM.
- **TTL cleanup skipped in test mode** — `startTTLCleanup()` returns early when `NODE_ENV=test`.
- **chokidar watcher skipped in test mode** — `startProfileWatcher()` returns early when `NODE_ENV=test`.
- **SQLite tests use `process.env.DATABASE_PATH = ':memory:'`** — set before `db.js` import so the singleton opens an in-memory database.
- **Golden Q&A JSON uses JS comments** — not valid JSON. TODO Phase 7: strip before CI hallu regression runner.
- **`franc-min` installed but unused** — reserved for i18n language detection guard in Phase 7.

---

## 8. Guardrail System Reference

### Layer 1 — Deterministic Entity Check (no LLM)
| Check | How |
|---|---|
| Company names | `compromise` NER + substring match against `profile.experience[].company` |
| Job titles | Regex `\w+ (Intern\|Engineer\|...)` + first-word match against profile titles |
| Tech skills | Regex scan (`TECH_SCAN_RE`) normalised against all `profile.skills` + all `project.tech` + all `experience.tech` |
| Blocked word "expert" | `/\bexpert\b/i` in answer AND NOT in profile JSON text |
| Employment claims | `worked / interned / employed ... at\|for X`, `Intern at X`, `joined X`: X must be a company in `experience` or an organisation named in `achievements`. A word that merely occurs somewhere in the profile (e.g. "Google" in "Google Gemini") is not enough. Technology names (`worked on the editor for React developers`) are skipped |
| Seniority | `senior / lead / staff / principal / head / chief / director / manager / architect` next to a role noun ("Lead Developer", "Tech Lead") must appear in the profile as that exact phrase ("Web Development Lead" is fine because the profile says so) |
| Durations | `N years / N months` (digits or words, "for a year") must be stated by the profile ("6 Months") or implied by it (2023–2027 is 4 years, 12 months is a year) |

**Declining clauses are not claims.** `utils/claims.js` removes clauses that say the profile does NOT cover something ("The profile doesn't list Kubernetes", "not 500 students") before Layers 1 and 2 run, splitting at contrast words so "doesn't list Kubernetes, but used AWS" still checks the AWS part. Without this every correct "no" would be rejected for naming the thing it denies. The regression runner applies the same rule to its trap checks.

### Layer 2 — Numeric Claim Verifier (LLM — `MODELS.AUXILIARY`)
- Extracts numbers via regex, filters 4-digit years + date-context numbers
- Caps at **5 numbers** per response
- Calls `claimVerifierPrompt` (Prompt A.3), expects exactly `"Yes"` or `"No"`
- Temperature: `0.0`
- **Only runs if Layer 1 passed**

### Layer 3 — Citation Enforcement (no LLM)
- Regex: `/\[([a-z]+-\d+|achievement|basic_info|skills)\]/g`
- Zero citations → `no_citation` violation
- Unknown ID → `invalid_citation` violation

### Retry Logic (Section 8.5)
```
Attempt 1: LLM → guardrail fails → use fallback, continue
Attempt 2: LLM → guardrail fails → suppress, guardrailViolation: true
```

---

## 9. Next Immediate Steps (Phase 4)

Start **only** when instructed:

1. Create `resume-template.typ` — Typst template with variable slots for all profile sections
2. `src/utils/resumeSelector.js` — deterministic content scorer (skill overlap × recency × impact, no LLM)
3. `src/utils/atsChecker.js` — pre-render ATS keyword check, populates `omittedKeywords`
4. `src/services/resumeService.js` — orchestrate: JD parse (reuse Phase 3 cache) → select → render → Cloudinary upload
5. `src/schemas/resume.js` — `ResumeRequestSchema`, `ResumeResponseSchema`
6. `src/routes/public/resume.js` — `POST /resume`
7. Update `server.js` — register `/resume` route
8. Add Cloudinary upload helper (SDK already in `package.json`)
9. Add per-token resume rate limiting: 5 requests / 24 hours (config: `RATE_LIMIT_RESUME_DAILY_MAX`)
10. Tests: `resume.test.js` — mock Typst + Cloudinary
