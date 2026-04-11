# Context & System Memory — Personal Portfolio Chatbot

## 0. Phase Tracker
- **Current Active Phase:** Phase 1 — Foundation + Golden Dataset
- **Phase Progress:**
  - [x] Phase 1 — Foundation + Golden Dataset
  - [ ] Phase 2 — Guardrails & Chat
  - [ ] Phase 3 — Portfolio API
  - [ ] Phase 4 — Resume Generation
  - [ ] Phase 5 — Student Features
  - [ ] Phase 6 — RAG Mode with Pinecone
  - [ ] Phase 7 — Polish & Buffer

---

## 1. Progress Summary

**Just completed:** Phase 1 — Foundation + Golden Dataset

**Working features:**
- Node.js v20.17.0 + Fastify project initialised (ESM, `"type": "module"`)
- `profile.json` schema in place (Alex Johnson placeholder — user must replace with real data)
- `llm-client.js` abstraction layer — ALL Gemini calls routed through here
- `context.js` — profile XML compiler, relevance scorer, `.profile.version` hash, chokidar watcher
- All utilities: `xml.js`, `relevance.js`, `hash.js`, `text.js`, `date.js`
- 100-pair Golden Q&A dataset built (`golden-qa/dataset.json`) — before pipeline code
- Unit tests for all utilities + context module
- Jest configured for ESM (`--experimental-vm-modules`)
- `Dockerfile` — Node 20.17.0-slim + Typst binary install
- `render.yaml` — Render Blueprint with Render Disk mount for SQLite
- `.env.example` — all required env vars documented
- Cold-start protection counter in `server.js`

---

## 2. Current File Structure

```bash
c:\Users\admin\Portfolio-backend\
├── .env.example
├── .gitignore
├── .profile.version            ← auto-generated on first initContext() call
├── Dockerfile
├── jest.setup.js
├── package.json
├── profile.json
├── render.yaml
├── golden-qa/
│   ├── dataset.json            ← 100 Q&A pairs (Phase 1 artifact)
│   └── README.md
├── src/
│   ├── config.js               ← Zod env validation
│   ├── context.js              ← XML compiler + chokidar watcher
│   ├── llm-client.js           ← LLM abstraction (Gemini 2.0 Flash + 1.5 Flash)
│   ├── server.js               ← Fastify skeleton + cold-start protection
│   └── utils/
│       ├── date.js
│       ├── hash.js
│       ├── relevance.js
│       ├── text.js
│       └── xml.js
├── tests/
│   ├── fixtures/
│   │   ├── profile-full.json
│   │   └── profile-minimal.json
│   └── unit/
│       ├── context.test.js
│       └── utils/
│           ├── hash.test.js
│           ├── relevance.test.js
│           ├── text.test.js
│           └── xml.test.js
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
npm install          # install dependencies
npm run dev          # development (--env-file=.env loads .env, node --watch auto-restarts)
npm start            # production (env vars injected by Render/Docker — no .env needed)
npm test             # Jest (ESM, --experimental-vm-modules) — works on Node v20.17.0+
npm run test:unit    # unit tests only
```

---

## 4. API Contracts (ONLY implemented routes)

| Method | Endpoint | Status | Auth |
|---|---|---|---|
| `GET` | `/health` | ✅ Implemented | None |

All other routes registered in Phases 2–5.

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

### XML Context Structure (from `buildProfileXml()`)
```xml
<candidate_profile>
  <basic_info><name/><headline/><education/><links/></basic_info>
  <skills>comma-separated</skills>
  <projects><project id="proj-xxx">...</project></projects>
  <experience><role id="exp-xxx">...</role></experience>
  <achievements><item/></achievements>
</candidate_profile>
```

### Per-Query Prompt Context Layout
```
<most_relevant>{sections scoring >= RELEVANCE_THRESHOLD, sorted desc}</most_relevant>
<full_profile>{all sections in standard order}</full_profile>
```

### Active Zod Schemas
- `src/config.js` — env var schema (all phases)

---

## 6. Dependency Map

| File | Imports From |
|---|---|
| `src/server.js` | `config.js`, `context.js` (dynamic import) |
| `src/context.js` | `utils/xml.js`, `utils/relevance.js`, `utils/hash.js`, `config.js`, `chokidar` |
| `src/llm-client.js` | `@google/generative-ai` |
| `src/config.js` | `zod` |
| `src/utils/xml.js` | — (pure) |
| `src/utils/relevance.js` | — (pure) |
| `src/utils/hash.js` | `crypto` (Node built-in), `fs/promises` |
| `src/utils/text.js` | — (pure) |
| `src/utils/date.js` | — (pure) |

---

## 7. Micro-Decisions & Constraints

- **ESM everywhere**: `"type": "module"` in `package.json`. All imports use `.js` extension.
- **Jest + ESM**: Uses `node --experimental-vm-modules` flag. `jest.setup.js` injects mock env vars via `setupFiles` (not `setupFilesAfterFramework`) so config.js validation passes without real API keys.
- **`llm-client.js` is the ONLY file that imports `@google/generative-ai`**. All other modules call `llm.generate()` / `llm.generateStream()`.
- **Gemini safety filters turned off** in `llm-client.js` — our own guardrail layer handles content validation (Phase 2).
- **chokidar watcher disabled** when `NODE_ENV=test` — prevents file watchers from hanging test runner.
- **`server.js` `start()` only fires when file is the entry point** — `if (process.argv[1]?.endsWith('server.js'))` — prevents server start on test imports.
- **`COLD_START_WINDOW_SECONDS=0`** in `jest.setup.js` — disables cold-start protection in tests.
- **Golden Q&A JSON uses JavaScript comments** (not valid JSON). Parser must strip comments before use OR the file must be converted to plain JSON. **TODO: strip comments before Phase 7 CI runner.**
- **`.profile.version`** is in `.gitignore` — generated at runtime, not version-controlled.

---

## 8. Next Immediate Steps (Phase 2)

Start **only** when instructed:

1. Implement `src/prompts.js` — all LLM prompt templates (Appendix A.1–A.10)
2. Implement `src/session.js` — in-memory session `Map`, `isProcessing` concurrency lock, TTL cleanup
3. Implement `src/services/guardrailService.js` — Layer 1 (entity check), Layer 2 (LLM numeric), Layer 3 (citation)
4. Implement `src/services/chatService.js` — context retrieval → LLM → guardrail → session update
5. Implement `src/services/sessionService.js`
6. Implement `src/middleware/auth.js` — `ADMIN_API_KEY` validation
7. Implement `src/middleware/sanitize.js` — XML sandboxing + prompt injection detection
8. Implement `src/routes/public/chat.js` — `POST /chat`
9. Implement schemas: `chat.js`, `common.js`, `admin.js`
10. Install: `compromise`, `franc-min`
