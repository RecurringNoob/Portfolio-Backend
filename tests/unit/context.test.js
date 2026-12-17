/**
 * tests/unit/context.test.js
 * Unit tests for src/context.js
 * Tests: XML compilation, relevance reordering, profile version generation.
 *
 * Note: initContext() reads './profile.json' from the working directory.
 * Tests run from the project root (where profile.json exists), so file I/O is real.
 * The chokidar watcher is suppressed in test mode (NODE_ENV=test).
 */

import { describe, it, expect, beforeAll } from '@jest/globals';
import {
  initContext,
  getCompiledContext,
  getProfile,
  getProfileVersion,
  buildContextForQuery,
  getVisibleProfile,
  getFullProfileXml,
} from '../../src/context.js';

// ── Setup ─────────────────────────────────────────────────────────────────
beforeAll(async () => {
  // Compile the real profile.json from the project root
  await initContext();
});

// ── getCompiledContext() ──────────────────────────────────────────────────
describe('getCompiledContext()', () => {
  it('returns an object with sections and fullXml', () => {
    const ctx = getCompiledContext();
    expect(ctx).toHaveProperty('sections');
    expect(ctx).toHaveProperty('fullXml');
  });

  it('sections contains expected keys', () => {
    const { sections } = getCompiledContext();
    expect(sections).toHaveProperty('basic_info');
    expect(sections).toHaveProperty('skills');
    expect(sections).toHaveProperty('projects');
    expect(sections).toHaveProperty('experience');
    expect(sections).toHaveProperty('achievements');
  });

  it('fullXml is a non-empty string wrapped in <candidate_profile>', () => {
    const { fullXml } = getCompiledContext();
    expect(typeof fullXml).toBe('string');
    expect(fullXml.length).toBeGreaterThan(100);
    expect(fullXml).toMatch(/^<candidate_profile>/);
    expect(fullXml).toMatch(/<\/candidate_profile>$/);
  });
});

// ── getProfile() ──────────────────────────────────────────────────────────
describe('getProfile()', () => {
  it('returns a parsed object with expected top-level keys', () => {
    const profile = getProfile();
    expect(profile).toHaveProperty('name');
    expect(profile).toHaveProperty('skills');
    expect(profile).toHaveProperty('projects');
    expect(profile).toHaveProperty('experience');
  });
});

// ── getProfileVersion() ───────────────────────────────────────────────────
describe('getProfileVersion()', () => {
  it('returns a 64-character hex SHA-256 hash', () => {
    const version = getProfileVersion();
    expect(version).toHaveLength(64);
    expect(version).toMatch(/^[0-9a-f]+$/);
  });
});

// ── buildContextForQuery() ────────────────────────────────────────────────
describe('buildContextForQuery()', () => {
  it('returns mostRelevant, fullProfile, scores, and profileVersion', () => {
    const result = buildContextForQuery('Node.js backend experience');
    expect(result).toHaveProperty('mostRelevant');
    expect(result).toHaveProperty('fullProfile');
    expect(result).toHaveProperty('scores');
    expect(result).toHaveProperty('profileVersion');
  });

  it('fullProfile contains all candidate data', () => {
    const { fullProfile } = buildContextForQuery('anything');
    expect(fullProfile).toContain('skills');
    expect(fullProfile).toContain('projects');
  });

  it('mostRelevant is non-empty for queries matching profile content', () => {
    const { mostRelevant } = buildContextForQuery('Node.js Redis');
    expect(mostRelevant.length).toBeGreaterThan(0);
  });

  it('mostRelevant is empty for queries with no profile keyword overlap', () => {
    // Using a very high threshold and an unrelated query
    // Override threshold to ensure no sections pass
    const { mostRelevant } = buildContextForQuery(
      'xyzzy-completely-unrelated-query-12345',
    );
    // With default threshold 0.2, an unrelated query produces empty mostRelevant
    expect(mostRelevant).toBe('');
  });

  it('scores is an object keyed by section name', () => {
    const { scores } = buildContextForQuery('Node.js');
    expect(typeof scores.skills).toBe('number');
    expect(typeof scores.projects).toBe('number');
  });

  it('applies fieldOverrides — GPA is shown only with includeGpa: true', () => {
    // Explicit on both sides, so this does not depend on the profile's own default preference.
    const shown  = buildContextForQuery('education', { includeGpa: true });
    const hidden = buildContextForQuery('education', { includeGpa: false });

    expect(shown.fullProfile).toContain('<gpa>');
    expect(hidden.fullProfile).not.toContain('<gpa>');
  });

  it('returns otherSections: every section exactly once across mostRelevant + otherSections', () => {
    const { mostRelevant, otherSections, fullProfile } = buildContextForQuery('projects', {});
    const sectionTags = ['<basic_info>', '<skills>', '<projects>', '<experience>', '<achievements>'];
    for (const tag of sectionTags) {
      const inRelevant = mostRelevant.includes(tag);
      const inOther    = otherSections.includes(tag);
      expect(inRelevant !== inOther).toBe(true); // in exactly one of the two
      expect(fullProfile).toContain(tag);
    }
  });
});

// ── getFullProfileXml() ───────────────────────────────────────────────────
describe('getFullProfileXml()', () => {
  it('returns a string containing all profile sections', () => {
    const xml = getFullProfileXml();
    expect(typeof xml).toBe('string');
    expect(xml).toContain('<skills>');
    expect(xml).toContain('<projects>');
    expect(xml).toContain('<experience>');
  });

  it('wraps output in <candidate_profile>', () => {
    const xml = getFullProfileXml();
    expect(xml).toMatch(/^<candidate_profile>/);
  });
});


// ── getVisibleProfile() ───────────────────────────────────────────────────
describe('getVisibleProfile()', () => {
  it('hides the GPA unless includeGpa is set (guardrails must not accept a hidden number)', () => {
    expect(getVisibleProfile({ includeGpa: false }).education.gpa).toBeUndefined();
    expect(getVisibleProfile({ includeGpa: true }).education.gpa).toBeDefined();
  });

  it('does not mutate the loaded profile', () => {
    const before = JSON.stringify(getProfile());
    getVisibleProfile({ includeGpa: false });
    expect(JSON.stringify(getProfile())).toBe(before);
  });
});

// ── Data integrity of the real profile.json ───────────────────────────────
describe('profile.json data integrity', () => {
  const profile = () => getProfile();

  it('every project has a unique id, and slugs (which drive /project/<slug> source links) are unique', () => {
    const ids   = profile().projects.map((p) => p.id);
    const slugs = profile().projects.map((p) => p.slug).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('a project that is not on the portfolio site yet has no slug, and its source link falls back to the projects section', () => {
    // sources.js: path = slug ? /project/<slug> : /#projects. Add the project to the site's
    // data and give it a slug here to link to its own page.
    for (const p of profile().projects.filter((x) => !x.slug)) {
      expect(typeof p.id).toBe('string');
      expect(p.title).toBeTruthy();
    }
  });

  it('every slugged project records the site title used for source-link labels', () => {
    for (const p of profile().projects.filter((x) => x.slug)) expect(typeof p.siteTitle).toBe('string');
  });

  it('never contains the word "expert" (presentation fields like difficulty must not be imported;', () => {
    // ...otherwise the "never say expert" guardrail switches itself off)
    expect(JSON.stringify(profile())).not.toMatch(/\bexpert\b/i);
  });

  it('repo URLs are real URLs or empty, and no two projects share one', () => {
    const repos = profile().projects.map((p) => p.repoUrl).filter((u) => u && u !== '#');
    expect(repos.every((u) => /^https?:\/\//.test(u))).toBe(true);
    expect(new Set(repos).size).toBe(repos.length);
  });
});
