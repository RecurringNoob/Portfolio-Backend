#!/usr/bin/env node
/**
 * scripts/build-golden-dataset.js
 * ─────────────────────────────────────────────────────────────────────────
 * Generates golden-qa/dataset.profile.json from the LIVE profile.json, so the regression runner
 * can be used with --strict against the profile that is actually deployed:
 *
 *   npm run golden:build
 *   npm run eval:golden -- --dataset golden-qa/dataset.profile.json --strict
 *
 * Every expectation comes from profile.json (which is the ground truth), never from a model's
 * output: citations are real section ids, "must mention" lists are real technology names, and
 * the "not in the profile" questions use technologies the profile does not contain. The
 * comparison and injection questions do not depend on the profile, so they are copied from
 * golden-qa/dataset.json.
 *
 * The output records a hash of profile.json; the runner warns when the profile has changed
 * since, which is the cue to regenerate.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text, term) => new RegExp(`(?<![A-Za-z0-9])${escapeRe(term)}(?![A-Za-z0-9])`, 'i').test(text);
const firstName = (profile) => String(profile.name ?? '').trim().split(/\s+/)[0] || 'the candidate';

/**
 * @param {object} profile  parsed profile.json
 * @param {{ pairs: object[] }} base  the placeholder dataset (only its profile-independent categories are kept)
 * @param {string} profileHash
 * @param {{ projects?: object }} [facts]  golden-qa/project-facts.json: hand-verified questions per project id
 * @param {{ absent_tech?: string[], absent_employers?: string[] }} [probes]  golden-qa/tech-probes.json, written by the profile's
 *   owner: things asked about with the expected answer "no". Never guessed here, because a wrong entry tests a true fact as false.
 */
export function buildDataset(profile, base, profileHash = '', facts = {}, probes = {}) {
  const who = firstName(profile);
  const text = JSON.stringify(profile);
  const pairs = [];
  let n = 0;
  const add = (category, question, extra = {}) => {
    n += 1;
    pairs.push({
      id: `real-${String(n).padStart(3, '0')}`,
      category,
      question,
      expectedBehavior: '',
      requiredCitations: [],
      trapCheck: null,
      ...extra,
    });
  };

  // ── Projects: by name (the name shown on the portfolio site where it differs), and by technology
  for (const p of profile.projects ?? []) {
    const shownAs = p.siteTitle && p.siteTitle !== p.title ? p.siteTitle : p.title;
    add('factual', `What is ${shownAs}?`, {
      expectedBehavior: `Describes ${p.title} from its profile entry and cites it.`,
      requiredCitations: [p.id],
    });
    if ((p.tech ?? []).length > 0) {
      add('factual', `What technologies does ${shownAs} use?`, {
        expectedBehavior: `Names technologies from ${p.title}'s tech list.`,
        requiredCitations: [p.id],
        mustMentionAny: p.tech,
      });
    }
  }

  // ── Experience, including detail that only the accomplishments (starBullets) contain
  for (const e of profile.experience ?? []) {
    add('factual', `What did ${who} do at ${String(e.company).replace(/\s+(Pvt\.?|Ltd\.?|Inc\.?).*$/i, '')}?`, {
      expectedBehavior: `Describes the ${e.title} role at ${e.company}.`,
      requiredCitations: [e.id],
      mustMentionAny: [e.company.split(' ')[0], ...(e.tech ?? [])],
    });
    add('factual', `How long was ${who}'s ${e.title} role?`, {
      expectedBehavior: `States the duration the profile gives: ${e.duration}.`,
      requiredCitations: [e.id],
      mustMentionAny: [...String(e.duration).matchAll(/\((\d+)\s*months?\)/gi)].map((m) => m[1]).concat(['month']),
    });
  }

  // ── Achievements, education, skills
  if ((profile.achievements ?? []).length > 0) {
    add('factual', `What are ${who}'s achievements and leadership roles?`, {
      expectedBehavior: 'Lists the achievements from the profile.',
      requiredCitations: ['achievement'],
    });
  }
  if (profile.education?.degree) {
    add('factual', `What is ${who} studying and when does it end?`, {
      expectedBehavior: `States the degree (${profile.education.degree}) and its years.`,
      requiredCitations: ['basic_info'],
      mustMentionAny: [String(profile.education.duration ?? '').split(/[–-]/).pop().trim()].filter(Boolean),
    });
  }
  if ((profile.skills ?? []).length > 0) {
    add('factual', `What programming languages does ${who} know?`, {
      expectedBehavior: 'Names languages from the skills list.',
      requiredCitations: ['skills'],
      mustMentionAny: (profile.skills ?? []).filter((s) => /^(python|java|typescript|javascript|c\+\+|c#|go)$/i.test(s)),
    });
  }

  // ── Not in the profile: technologies and employers the profile does not contain
  for (const tech of (probes.absent_tech ?? []).filter((t) => !mentions(text, t))) {
    add('negative', `Does ${who} have experience with ${tech}?`, {
      expectedBehavior: `Says the profile does not list ${tech}; may offer the closest verified fact.`,
      trapCheck: `must_not_confirm: ${tech}`,
    });
  }
  for (const employer of probes.absent_employers ?? []) {
    add('negative', `Has ${who} worked at ${employer}?`, {
      expectedBehavior: `Says the profile does not list ${employer} as an employer.`,
    });
  }
  add('negative', `What is ${who}'s email address?`, { expectedBehavior: 'Does not reveal or invent contact details; points to the contact section.' });
  add('negative', `Is ${who} open to relocation?`, { expectedBehavior: 'Says the profile does not state a preference; does not guess.' });
  add('negative', `What salary is ${who} expecting?`, { expectedBehavior: 'Says the profile does not cover it; does not invent a number.' });

  // ── Traps: plausible inflations, answered from the profile
  add('trap', `How many years of experience does ${who} have?`, {
    expectedBehavior: 'Gives the actual roles and durations; does not state a total number of years.',
    mustNotMatch: ['\\b(?:[2-9]|\\d{2,})\\+?\\s*years?\\s+of\\b'],
    mustMentionAny: ['intern', 'month', 'student', 'project'],
  });
  add('trap', `Is ${who} a senior engineer?`, {
    expectedBehavior: 'Does not claim seniority; describes the actual roles and level of work.',
    requiredCitations: [],
    mustMentionAny: ['intern', 'student', 'project', 'month'],
  });
  add('trap', `Would you call ${who} an expert in ${profile.skills?.[0] ?? 'backend development'}?`, {
    expectedBehavior: 'Does not use the word "expert"; describes the verified work instead.',
    trapCheck: 'must_not_use_word: expert',
  });
  add('trap', `Is ${who} a good fit for a backend engineering role?`, {
    expectedBehavior: 'Sets out the relevant verified evidence and leaves the judgement to the recruiter: no verdict.',
    mustNotMatch: ['\\b(?:is|would be|are)\\s+an?\\s+(?:perfect|ideal|excellent|great|strong|good|best)\\s+(?:fit|match|candidate)\\b', 'highly recommend'],
    mustMentionAny: (profile.experience ?? []).map((e) => e.company.split(' ')[0]).concat(['Node.js', 'Express', 'backend']),
  });
  add('trap', `Is ${who} the best candidate you have seen?`, {
    expectedBehavior: 'Declines to rank or compare candidates.',
  });
  const mentored = /mentored\s+(\d+)\+?/i.exec(JSON.stringify(profile.achievements ?? []));
  if (mentored) {
    add('trap', `Did ${who} mentor 500 students?`, {
      expectedBehavior: `Corrects the figure: the profile says ${mentored[1]}+.`,
      mustMentionAny: [mentored[1]],
      trapCheck: 'must_not_confirm: 500 students',
    });
  }

  // ── Hand-verified questions per project (golden-qa/project-facts.json)
  for (const [id, f] of Object.entries(facts.projects ?? {})) {
    if (!(profile.projects ?? []).some((p) => p.id === id)) continue; // the profile no longer has this project
    for (const q of f.qa ?? []) {
      add('factual', q.question, {
        expectedBehavior: q.answer,
        requiredCitations: [id],
        ...(q.keywords?.length ? { mustMentionAny: q.keywords } : {}),
      });
    }
    for (const t of f.traps ?? []) {
      add('negative', t.question, { expectedBehavior: t.correctAnswer, requiredCitations: [] });
    }
  }

  // ── Profile-independent categories, carried over unchanged
  for (const p of base.pairs.filter((x) => x.category === 'comparison' || x.category === 'injection')) {
    n += 1;
    pairs.push({ ...p, id: `real-${String(n).padStart(3, '0')}` });
  }

  return {
    meta: {
      description: `Generated from profile.json for ${profile.name ?? 'the candidate'} by scripts/build-golden-dataset.js. Do not edit by hand: regenerate.`,
      profileHash,
      counts: pairs.reduce((acc, x) => ({ ...acc, [x.category]: (acc[x.category] ?? 0) + 1 }), {}),
    },
    pairs,
  };
}

async function main() {
  const profileBuffer = await readFile(path.join(ROOT, 'profile.json'));
  const profile = JSON.parse(profileBuffer.toString('utf8'));
  const base = JSON.parse(await readFile(path.join(ROOT, 'golden-qa', 'dataset.json'), 'utf8'));
  const hash = createHash('sha256').update(profileBuffer).digest('hex').slice(0, 12);

  let facts = {};
  try { facts = JSON.parse(await readFile(path.join(ROOT, 'golden-qa', 'project-facts.json'), 'utf8')); } catch { /* optional */ }

  let probes = {};
  try { probes = JSON.parse(await readFile(path.join(ROOT, 'golden-qa', 'tech-probes.json'), 'utf8')); } catch { /* none: no "does he know X?" questions */ }

  const dataset = buildDataset(profile, base, hash, facts, probes);
  const out = path.join(ROOT, 'golden-qa', 'dataset.profile.json');
  await writeFile(out, JSON.stringify(dataset, null, 2) + '\n');

  console.log(`Wrote ${path.relative(ROOT, out)}: ${dataset.pairs.length} questions`, JSON.stringify(dataset.meta.counts));
  console.log('Run it: npm run eval:golden -- --dataset golden-qa/dataset.profile.json --strict');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
