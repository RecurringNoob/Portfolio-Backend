# Context & System Memory — Personal Portfolio Chatbot

## 0. Phase Tracker
- **Current Active Phase:** Phase 2 — Guardrails & Chat ✅ COMPLETE
- **Phase Progress:**
  - [x] Phase 1 — Foundation + Golden Dataset
  - [x] Phase 2 — Guardrails & Chat
  - [ ] Phase 3 — Portfolio API
  - [ ] Phase 4 — Resume Generation
  - [ ] Phase 5 — Student Features
  - [ ] Phase 6 — RAG Mode with Pinecone
  - [ ] Phase 7 — Polish & Buffer

---

## 1. Progress Summary

**Just completed:** Phase 2 — Guardrails & Chat

**All working features (Phase 1 + 2):**
- Node.js v20.17.0 + Fastify + Zod type provider wired (`@fastify/type-provider-zod`)
- `profile.json` schema in place (replace Alex Johnson placeholder with real data)
- `llm-client.js` — ALL Gemini calls routed through here (no direct SDK imports elsewhere)
- `context.js` — profile XML compiler, relevance scorer, `.profile.version`, chokidar watcher
- `prompts.js` — all 10 LLM prompt templates (A.1–A.10), pure functions, no side effects
- `session.js` — in-memory session Map, `isProcessing` concurrency lock, TTL cleanup (1hr)
- `middleware/auth.js` — admin key (timing-safe comparison) + consent token stub (Phase 3)
- `middleware/sanitize.js` — 12-pattern injection detection + XML sandboxing utility
- `services/sessionService.js` — session lifecycle, summarization at 2,000 tokens (keeps last 5 turns)
- `services/guardrailService.js` — 3-layer guardrail (entity/numeric/citation) + fallback builder
- `services/chatService.js` — full pipeline: intent → context → LLM → guardrail (1 retry) → session
- `routes/public/chat.js` — `POST /chat` thin wrapper
- `utils/coldStart.js` — extracted cold-start check (avoids server.js circular dependency)
- All utilities: `xml.js`, `relevance.js`, `hash.js`, `text.js`, `date.js`
- 100-pair Golden Q&A dataset (`golden-qa/dataset.json`)
- Unit + integration tests: utilities, context, guardrail, chat routes, session concurrency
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
│   ├── config.js               ← Zod env validation
│   ├── context.js              ← XML compiler + relevance scorer + chokidar watcher
│   ├── llm-client.js           ← LLM abstraction (ONLY file that imports @google/generative-ai)
│   ├── prompts.js              ← ALL 10 prompt templates (A.1–A.10)
│   ├── session.js              ← in-memory store + concurrency lock + TTL cleanup
│   ├── server.js               ← Fastify — Zod provider, sanitize hook, chat route, TTL start
│   ├── middleware/
│   │   ├── auth.js             ← adminAuthMiddleware + consentTokenMiddleware (Phase 2 stub)
│   │   └── sanitize.js         ← injection detection + sandboxUserInput()
│   ├── routes/
│   │   └── public/
│   │       └── chat.js         ← POST /chat
│   ├── schemas/
│   │   ├── admin.js
│   │   ├── chat.js             ← ChatRequestSchema + ChatResponseSchema
│   │   └── common.js           ← SessionIdSchema, UuidSchema, MessageSchema
│   ├── services/
│   │   ├── chatService.js      ← full pipeline orchestrator
│   │   ├── guardrailService.js ← 3-layer guardrail + orchestrator
│   │   └── sessionService.js   ← session lifecycle + summarization + withSessionLock
│   └── utils/
│       ├── coldStart.js        ← isColdStartPeriod() (extracted from server.js)
│       ├── date.js
│       ├── hash.js
│       ├── relevance.js
│       ├── text.js
│       └── xml.js
└── tests/
    ├── fixtures/
    │   ├── profile-full.json
    │   └── profile-minimal.json
    ├── integration/
    │   ├── chat-routes.test.js
    │   └── session-concurrency.test.js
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
npm install                    # install all dependencies (includes compromise, franc-min)
npm run dev                    # development (--env-file=.env + node --watch)
npm start                      # production (env injected by Render/Docker)
npm test                       # all tests (Jest ESM, --experimental-vm-modules)
npm run test:unit              # unit tests only
npm run test:integration       # integration tests only
```

**Manual smoke test (after npm run dev):**
```bash
curl -X POST http://localhost:3000/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "Does this candidate know Node.js?", "sessionId": null}'
```
Expected: `reply` contains `[proj-001]`, `guardrailViolation: false`.

---


## 4. API Contracts (Frontend Reference)

> **Base URL (local):** `http://localhost:3000`
> **Base URL (prod):** Set by `RENDER_URL` env var on deployment

### Global Notes

| Header | Required on | Value |
|---|---|---|
| `Content-Type` | All `POST` | `application/json` |
| `X-Consent-Token` | `/chat`, `/job-match`, `/feedback` | Token ID (`tkn_<uuid>`) issued via `POST /student/tokens`. **Optional in `NODE_ENV=development`, required in production.** |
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
Core recruiter-facing chat endpoint.

**Rate limit:** 100 requests / 24 hours per `X-Consent-Token`
**Cold-start:** Returns `503` during the 30-second warm-up window.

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
  "reply":              "Yes, Alex has strong Node.js experience from CampusChat [proj-001].",
  "sessionId":          "550e8400-e29b-41d4-a716-446655440000",
  "sourcesUsed":        ["proj-001"],
  "feedbackPrompt":     "Was this helpful?",
  "feedbackId":         "7b8d3f1a-aa4c-4b3e-8c22-1234567890ab",
  "guardrailViolation": false
}
```
| Field | Type | Notes |
|---|---|---|
| `reply` | `string` | LLM response (guardrail-verified) |
| `sessionId` | `uuid` | Persist this and pass back in subsequent turns |
| `sourcesUsed` | `string[]` | Citation IDs referenced in the reply |
| `feedbackPrompt` | `string` | Display this next to thumbs up/down buttons |
| `feedbackId` | `uuid` | Pass to `POST /feedback` when user rates the reply |
| `guardrailViolation` | `boolean` | `true` means a fallback response was used |

**Error responses:**

| Code | Cause |
|---|---|
| `400` | Invalid `message` (empty / too long) or malformed `sessionId` |
| `401` | Missing or invalid `X-Consent-Token` (production only) |
| `429` | Session already processing another request, OR prompt injection detected, OR rate limit exceeded |
| `503` | Server cold-start window (retry after 30s) |

```bash
# Development (no token needed)
curl -X POST http://localhost:3000/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "What projects has this candidate built?", "sessionId": null}'

# Production (token required)
curl -X POST https://your-app.onrender.com/chat \
  -H "Content-Type: application/json" \
  -H "X-Consent-Token: tkn_550e8400-e29b-41d4-a716-446655440000" \
  -d '{"message": "What projects has this candidate built?", "sessionId": null}'
```

---

#### `POST /job-match`
Parses a job description and scores the candidate's profile against it.
Results are cached by JD hash (24h) — repeat submissions of identical JDs are free.

**Rate limit:** 10 requests / 24 hours per `X-Consent-Token`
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

**Rate limit:** None
**Auth:** `X-Consent-Token` (dev: optional)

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
  -H "X-Consent-Token: tkn_<id>" \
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
- `src/schemas/chat.js` — `ChatRequestSchema`, `ChatResponseSchema`
- `src/schemas/admin.js` — `AdminAuthHeaderSchema`

---

## 6. Dependency Map

| File | Imports From |
|---|---|
| `src/server.js` | `config.js`, `@fastify/type-provider-zod`, `middleware/sanitize.js`, `routes/public/chat.js`, `session.js`, `context.js` (dynamic) |
| `src/routes/public/chat.js` | `services/chatService.js`, `schemas/chat.js`, `utils/coldStart.js`, `middleware/auth.js` |
| `src/services/chatService.js` | `llm-client.js`, `config.js`, `context.js`, `services/sessionService.js`, `services/guardrailService.js`, `prompts.js`, `middleware/sanitize.js` |
| `src/services/guardrailService.js` | `compromise`, `llm-client.js`, `config.js`, `prompts.js` |
| `src/services/sessionService.js` | `session.js`, `llm-client.js`, `config.js`, `prompts.js`, `utils/text.js` |
| `src/middleware/auth.js` | `crypto` (built-in), `config.js` |
| `src/middleware/sanitize.js` | `utils/xml.js` |
| `src/context.js` | `utils/xml.js`, `utils/relevance.js`, `utils/hash.js`, `config.js`, `chokidar` |
| `src/llm-client.js` | `@google/generative-ai` (**only file that imports this**) |
| `src/utils/coldStart.js` | — (pure, reads `process.env`) |
| `src/config.js` | `zod` |
| `src/utils/xml.js` | — (pure) |
| `src/utils/relevance.js` | — (pure) |
| `src/utils/hash.js` | `crypto`, `fs/promises` |
| `src/utils/text.js` | — (pure) |
| `src/utils/date.js` | — (pure) |
| `src/session.js` | `crypto` (built-in) |

---

## 7. Micro-Decisions & Constraints

- **ESM everywhere** — `"type": "module"`, all imports use `.js` extension.
- **Jest + ESM** — `node --experimental-vm-modules`. `jest.setup.js` sets mock env vars via `setupFiles`. Integration tests use `jest.unstable_mockModule` for ESM-safe mocking.
- **`llm-client.js` is the ONLY `@google/generative-ai` importer** — all others call `llm.generate()` / `llm.generateStream()`.
- **Zod type provider** — `serializerCompiler` + `validatorCompiler` from `@fastify/type-provider-zod` registered in `server.js` for schema-driven route validation.
- **`isColdStartPeriod()` lives in `utils/coldStart.js`** — extracted from `server.js` to break the `server.js → routes → server.js` circular dependency.
- **`releaseLock()` takes `sessionId` (not session object)** — ensures we call release on the current Map reference, not a stale copy made before `updateSession` ran `Object.assign`.
- **Layer 2 (numeric guardrail) skips when Layer 1 fails** — avoids paying LLM cost for obviously bad answers.
- **Layer 2 capped at 5 numbers per response** — prevents runaway LLM calls.
- **1 guardrail retry max** — on second violation, suppress and set `guardrailViolation: true`.
- **Streaming + guardrail** — `generateStream()` is called but the full accumulated return value is used; guardrail runs on complete text before returning to client (no true SSE in Phase 2).
- **`consentTokenMiddleware` is a stub** — attached as per-route `preHandler` on `/chat`. Sets `request.token`, `request.fieldOverrides`, `request.companyContext` to empty defaults. Full validation comes in Phase 3.
- **TTL cleanup skipped in test mode** — `startTTLCleanup()` returns early when `NODE_ENV=test`.
- **chokidar watcher skipped in test mode** — `startProfileWatcher()` returns early when `NODE_ENV=test`.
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

## 9. Next Immediate Steps (Phase 3)

Start **only** when instructed:

1. Install: `better-sqlite3`
2. `src/db.js` — SQLite setup: `tokens`, `rate_limits`, `feedback` tables; WAL mode
3. `src/schemas/token.js` — token create/validate/fieldOverrides schemas
4. `src/schemas/jobMatch.js` — POST /job-match request/response
5. `src/schemas/feedback.js` — POST /feedback schema
6. `src/services/tokenService.js` — issue, validate, revoke, increment; AES-256-GCM encryption stub
7. `src/services/rateLimitService.js` — SQLite sliding-window rate limiter
8. `src/services/feedbackService.js` — store thumbs signals
9. `src/middleware/ratelimit.js` — thin wrapper → rateLimitService → 429
10. `src/utils/jdParser.js` — two-pass JD keyword extraction + ATS check
11. `src/routes/public/config.js` — `GET /config`
12. `src/routes/public/manifest.js` — `GET /manifest`
13. `src/routes/public/jobMatch.js` — `POST /job-match` (JD hash cache)
14. `src/routes/public/feedback.js` — `POST /feedback`
15. `src/routes/student/tokens.js` — `POST/DELETE /student/tokens`
16. Harden `consentTokenMiddleware` — full SQLite token validation + `fieldOverrides` loading
17. Add `resetExisting` session-reset flow to `/chat` (rate-limited per token)
18. `GET /config`, comparison hard-block + large-body auto-routing in `chatService.js`
19. Tests: `token-auth.test.js`
