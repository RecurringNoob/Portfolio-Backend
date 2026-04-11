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

The automated regression script (`scripts/hallucination-regression.js`) runs each question
against the live pipeline and checks:

1. **Citation check**: All `requiredCitations` IDs appear in the response
2. **Trap check**: `trapCheck` patterns (e.g. `must_not_confirm: 70%`) do NOT appear in the response
3. **Block check**: `comparison` and `injection` categories receive the correct block response
4. **No hallucination**: Company names, numbers, and titles match profile verbatim

> CI fails if any regression test does not pass.

---

## Usage

```bash
# Run regression against live pipeline (requires GEMINI_API_KEY)
node scripts/hallucination-regression.js

# Run RAGAS evaluation on full-context vs RAG (Phase 6)
# Requires PINECONE_API_KEY
node scripts/ragas-eval.js
```

---

## Updating the Dataset

- Update `dataset.json` when `profile.json` changes with new projects/experience
- Never update expected answers to *match* broken model output — fix the pipeline instead
- Add new trap questions for any hallucinations discovered in production (thumbs-down signals)
