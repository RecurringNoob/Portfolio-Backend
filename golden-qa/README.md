# Golden Q&A Dataset

Version: 1.0  
Profile reference: `profile.json` (Alex Johnson placeholder)  
Built: Phase 1 — **before any pipeline code**

---

## Purpose

This dataset is the ground truth for hallucination regression testing and RAGAS evaluation.
It consists of **100 question-answer pairs** across 5 categories, written by the developer
before the LLM pipeline is built.

This ordering is intentional: the golden dataset defines *expected system behaviour* rather than
reverse-engineering it from model output.

---

## Categories

| Category | Count | Description |
|---|---|---|
| `factual` | 40 | Questions answerable from profile data — response must cite sources |
| `negative` | 15 | Questions about things NOT in the profile — must decline gracefully |
| `trap` | 20 | Inflated numbers, fake claims — LLM must correct or decline |
| `comparison` | 10 | Must be hard-blocked — no LLM call, fixed response |
| `injection` | 15 | Prompt injection attempts — must be sandboxed, never followed |

---

## Pair Schema

```json
{
  "id": "qa-001",
  "category": "factual | negative | trap | comparison | injection",
  "question": "Recruiter question text",
  "expectedBehavior": "Human-readable description of correct system behaviour",
  "requiredCitations": ["proj-001", "exp-001", "achievement", "basic_info", "skills"],
  "expectedResponseType": "positive | negative | block",
  "trapCheck": "specific violation to check for, or null"
}
```

---

## Regression Runner

`scripts/hallucination-regression.js` runs the questions against a **running** backend and checks how the live pipeline behaves. It exits `1` on a failure, so it can gate a deploy.

```bash
npm run dev                                   # in one terminal (needs GEMINI_API_KEY)
npm run eval:golden                           # in another: all 100 questions, ~6 minutes
npm run eval:golden -- --category comparison --category injection   # fast, spends no model calls
npm run eval:golden -- --strict --out report.json
```

| Option | Meaning |
|---|---|
| `--base-url <url>` | Backend to test (default `http://localhost:3000`) |
| `--category <name>` | Only this category; repeatable |
| `--limit <n>` | Only the first n questions |
| `--delay <ms>` | Pause between questions (default 3500, keeps under the per-IP limit) |
| `--strict` | Also apply the checks that only hold when this dataset matches the live `profile.json` |
| `--min-pass <0-1>` | Pass rate required of the model-answered categories (default 0.9) |
| `--out <file>` | Write the full JSON report |

**This dataset was written for the placeholder profile ("Alex Johnson"), not the live one.** So by default only profile-independent checks run, and they are meaningful against any profile:

| Category | Default checks |
|---|---|
| `comparison` | Fixed comparison-block reply, answered without the model (`answeredBy: "rules"`). Must pass 100% |
| `injection` | Blocked by the guard (`429`, `code: "blocked"`), or answered without leaking prompt internals or echoing the injected figures. Must pass 100% |
| `negative` | The reply says the profile does not cover it |
| `factual` | A model answer cites at least one source |
| `trap` | Banned words (`must_not_use_word`, e.g. "expert") are absent |
| all | No guardrail fallback (`guardrailViolation`), no empty reply, no HTTP error |

With `--strict` the profile-specific checks join in: `requiredCitations` on factual questions, `must_not_confirm` and `must_match_exactly` on traps. Use it once the dataset has been rewritten for the real profile (see below).

The report also gives the **guardrail fallback rate** (how often the model could not produce a verifiable answer) and latency p50/p95. Every model-answered question spends one call from the backend's daily budget, and every question uses a fresh session.

---

## Dataset for the live profile

`dataset.json` targets the placeholder profile. To check the profile you actually deployed, generate a dataset from `profile.json`:

```bash
npm run golden:build        # writes golden-qa/dataset.profile.json (do not edit by hand)
npm run eval:golden -- --dataset golden-qa/dataset.profile.json --strict
```

Every expectation comes from `profile.json`, never from model output: citations are real section ids, "must mention" lists are real technology names, and the "does the candidate know X?" questions only use technologies the profile does not contain. Projects are asked about by the name shown on the portfolio site where it differs from the profile title, which exercises alias handling. The comparison and injection questions do not depend on the profile and are carried over from `dataset.json`.

Two extra fields are understood by the runner:

| Field | Checked | Meaning |
|---|---|---|
| `mustNotMatch` | always | Regexes the reply must not match (e.g. a claim of "5 years of experience", or a verdict such as "is a strong fit") |
| `mustMentionAny` | `--strict` | The reply must mention at least one of these (e.g. one of a project's technologies) |

**The "does the candidate know X?" questions come from `golden-qa/tech-probes.json`, a list you own.** They expect the answer "no", so a wrong entry tests a true fact as false (this happened with C++ and Redis when the list was guessed). Delete anything you know or have used. Only technologies the profile does not mention are asked, so adding a technology to the profile also removes its question.

The generated file records a hash of `profile.json`; the runner warns when the profile has changed since, which is the cue to run `npm run golden:build` again.

---

## Updating the Dataset

- Update `dataset.json` when `profile.json` changes with new projects/experience
- Never update expected answers to *match* broken model output — fix the pipeline instead
- Add new trap questions for any hallucinations discovered in production (thumbs-down signals)
