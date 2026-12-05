#!/usr/bin/env node
/**
 * Keeps profile.json in step with the portfolio website's own project data, so the chatbot
 * can answer about every project the site shows (and by the names the site uses).
 *
 *   node scripts/sync-from-site.mjs --site ../Portfolio            # apply
 *   node scripts/sync-from-site.mjs --site ../Portfolio --dry-run  # preview only
 *
 * What it does (idempotent, additive, never overwrites hand-written text):
 *   - existing project: adds `slug` (site id, used for /project/<slug> links), `siteTitle`, `aliases`
 *     (the site's title when it differs), and fills `repoUrl` / `liveUrl` where missing or "#".
 *   - project missing from profile.json: appends a new proj-0NN entry built from the site's
 *     description, technologies, role, year, case study, feature descriptions and metrics.
 *
 * What it deliberately does NOT import: `match`, `rating`, `difficulty`, `image`, `tags`.
 * They are presentation (a Netflix-style "99% Match", difficulty "Expert"...), not facts, and
 * importing them would also disable the "never say expert" guardrail.
 *
 * Review `git diff profile.json` afterwards: this is your resume data.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Accepts both `--key=value` and `--key value`; a bare `--flag` is true. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const [key, inline] = argv[i].slice(2).split('=');
    if (inline !== undefined) out[key] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[key] = argv[++i];
    else out[key] = true;
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const siteRoot = path.resolve(typeof args.site === 'string' ? args.site : '../Portfolio');
const profilePath = path.resolve(typeof args.profile === 'string' ? args.profile : 'profile.json');
const dryRun = Boolean(args['dry-run']);

/** Existing profile.json id -> site id. Verified by title and tech stack. */
const EXISTING = {
  'proj-001': 'webrtc-platform',
  'proj-002': 'ecommerce-supabase',
  'proj-003': 'pdf-editor',
  'proj-004': 'fake-news-detection',
  'proj-005': 'travel-billing',
  'proj-006': 'object-detection',
  'proj-007': 'predictive-maintenance',
  'proj-008': 'blog-platform',
  'proj-009': 'college-mgmt',
};
/** Entries on the site that are not projects (CV rows). */
const NOT_PROJECTS = new Set(['about-me', 'skills', 'mentox-internship', 'btech-cse', 'acm-leadership']);

const isUrl = (v) => typeof v === 'string' && /^https?:\/\//i.test(v);
const unusable = (v) => !v || v === '#';

let siteData;
try {
  siteData = await import(pathToFileURL(path.join(siteRoot, 'src/data/profiles.js')).href);
} catch (err) {
  console.error(`Could not load ${siteRoot}/src/data/profiles.js\n${err.message}\nPass --site <path to the portfolio repo>.`);
  process.exit(2);
}
const siteProjects = siteData.getAllProjects().filter((p) => !NOT_PROJECTS.has(p.id));
const bySiteId = new Map(siteProjects.map((p) => [p.id, p]));

const raw = await readFile(profilePath, 'utf8');
const profile = JSON.parse(raw);
const log = [];

// A repo/demo URL claimed by more than one project is almost certainly a copy-paste slip on
// the site. Do not spread it into the chatbot; report it instead.
function sharedUrls(field) {
  const owners = new Map();
  for (const p of siteProjects) {
    const u = p.links?.[field];
    if (isUrl(u)) owners.set(u, [...(owners.get(u) ?? []), p.id]);
  }
  return new Map([...owners].filter(([, ids]) => ids.length > 1));
}
const sharedCode = sharedUrls('code');
const sharedDemo = sharedUrls('demo');
for (const [url, ids] of sharedCode) log.push(`WARN repo URL shared by ${ids.join(', ')} -> not imported: ${url}`);
for (const [url, ids] of sharedDemo) log.push(`WARN demo URL shared by ${ids.join(', ')} -> not imported: ${url}`);
const codeUrl = (site) => (isUrl(site.links?.code) && !sharedCode.has(site.links.code) ? site.links.code : '');
const demoUrl = (site) => (isUrl(site.links?.demo) && !sharedDemo.has(site.links.demo) ? site.links.demo : '');

// ── 1. existing projects ─────────────────────────────────────────────────
for (const proj of profile.projects) {
  const siteId = proj.slug ?? EXISTING[proj.id];
  const site = siteId && bySiteId.get(siteId);
  if (!site) continue;

  if (!proj.slug) { proj.slug = siteId; log.push(`${proj.id}: slug = ${siteId}`); }
  // The name the website shows for this project: used as the label of source links in chat,
  // so the label matches the page it opens.
  if (proj.siteTitle !== site.title) { proj.siteTitle = site.title; log.push(`${proj.id}: siteTitle = ${site.title}`); }

  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const names = new Set([proj.title, ...(proj.aliases ?? [])].map(norm));
  const wanted = [site.title, site.title.replace(/\s+/g, '')]; // "Campus Chat", "CampusChat"
  const aliases = [...(proj.aliases ?? [])];
  for (const w of wanted) if (!names.has(norm(w))) { aliases.push(w); names.add(norm(w)); }
  if (aliases.length !== (proj.aliases ?? []).length) {
    proj.aliases = aliases; log.push(`${proj.id}: aliases = ${aliases.join(' | ')}`);
  }

  if (unusable(proj.repoUrl) && codeUrl(site)) { proj.repoUrl = codeUrl(site); log.push(`${proj.id}: repoUrl = ${proj.repoUrl}`); }
  if (!proj.liveUrl && demoUrl(site)) { proj.liveUrl = demoUrl(site); log.push(`${proj.id}: liveUrl = ${proj.liveUrl}`); }

  if (site.year && proj.period && String(site.year) !== String(proj.period)) {
    log.push(`${proj.id}: NOTE year differs (profile ${proj.period}, site ${site.year}), left unchanged`);
  }
}

// ── 2. projects the profile does not have yet ────────────────────────────
const known = new Set(profile.projects.map((p) => p.slug).filter(Boolean));
let nextNum = Math.max(0, ...profile.projects.map((p) => Number(String(p.id).split('-')[1]) || 0)) + 1;

for (const site of siteProjects) {
  if (known.has(site.id)) continue;
  const id = `proj-${String(nextNum++).padStart(3, '0')}`;
  const entry = {
    id,
    title: site.title,
    slug: site.id,
    siteTitle: site.title,
    description: site.description,
    tech: site.technologies ?? [],
    impact: site.caseStudy?.outcome ?? '',
    role: site.role ?? '',
    repoUrl: codeUrl(site),
    period: String(site.year ?? ''),
    starBullets: (site.features ?? []).map((f) => f.desc).filter(Boolean).slice(0, 4),
  };
  if (demoUrl(site)) entry.liveUrl = demoUrl(site);
  const metrics = (site.metrics ?? []).filter((m) => m.label && m.value).map((m) => `${m.label}: ${m.value}`);
  if (metrics.length) entry.metrics = metrics;
  if (!entry.impact) delete entry.impact;
  profile.projects.push(entry);
  log.push(`ADDED ${id} "${site.title}" (slug ${site.id}, ${entry.starBullets.length} bullets, ${metrics.length} metrics)`);
}

if (log.length) console.log(log.map((l) => '  ' + l).join('\n'));

// Preserve the file's existing formatting (2-space JSON, no trailing newline).
const output = JSON.stringify(profile, null, 2) + (raw.endsWith('\n') ? '\n' : '');
if (output === raw) { console.log('\nprofile.json is already in sync, nothing to write.'); process.exit(0); }
if (dryRun) { console.log('\n(dry run: profile.json not written)'); process.exit(0); }

await writeFile(profilePath, output);
console.log(`\nWrote ${profilePath}. Review with: git diff profile.json`);
