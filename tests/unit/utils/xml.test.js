/**
 * tests/unit/utils/xml.test.js
 * Unit tests for src/utils/xml.js
 */

import { describe, it, expect } from '@jest/globals';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { escapeXml, wrapTag, buildProfileXml } from '../../../src/utils/xml.js';

const fullProfile = JSON.parse(
  readFileSync(resolve('./tests/fixtures/profile-full.json'), 'utf8'),
);
const minimalProfile = JSON.parse(
  readFileSync(resolve('./tests/fixtures/profile-minimal.json'), 'utf8'),
);

describe('escapeXml()', () => {
  it('escapes ampersand', () => {
    expect(escapeXml('Codeforces & GitHub')).toBe('Codeforces &amp; GitHub');
  });

  it('escapes less-than and greater-than', () => {
    expect(escapeXml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('escapes double quotes', () => {
    expect(escapeXml('say "hello"')).toBe('say &quot;hello&quot;');
  });

  it('escapes single quotes', () => {
    expect(escapeXml("it's")).toBe('it&apos;s');
  });

  it('returns empty string for null / undefined', () => {
    expect(escapeXml(null)).toBe('');
    expect(escapeXml(undefined)).toBe('');
  });

  it('converts numbers to string', () => {
    expect(escapeXml(42)).toBe('42');
  });

  it('does not double-escape already-escaped sequences', () => {
    // & → &amp; (not &amp;amp;)
    const result = escapeXml('&');
    expect(result).toBe('&amp;');
    expect(result).not.toContain('&amp;amp;');
  });
});

describe('wrapTag()', () => {
  it('produces a valid XML element', () => {
    expect(wrapTag('name', 'Alex')).toBe('<name>Alex</name>');
  });

  it('includes attributes in opening tag', () => {
    expect(wrapTag('project', 'content', { id: 'proj-001' })).toBe(
      '<project id="proj-001">content</project>',
    );
  });

  it('escapes attribute values', () => {
    expect(wrapTag('link', 'url', { href: 'https://a.com/b&c' })).toContain('&amp;');
  });

  it('handles empty attributes object', () => {
    expect(wrapTag('tag', 'value', {})).toBe('<tag>value</tag>');
  });
});

describe('buildProfileXml()', () => {
  it('returns sections map and fullXml string', () => {
    const { sections, fullXml } = buildProfileXml(fullProfile);
    expect(typeof sections).toBe('object');
    expect(typeof fullXml).toBe('string');
  });

  it('includes expected top-level section keys', () => {
    const { sections } = buildProfileXml(fullProfile);
    expect(sections).toHaveProperty('basic_info');
    expect(sections).toHaveProperty('skills');
    expect(sections).toHaveProperty('projects');
    expect(sections).toHaveProperty('experience');
    expect(sections).toHaveProperty('achievements');
  });

  it('fullXml is wrapped in <candidate_profile>', () => {
    const { fullXml } = buildProfileXml(fullProfile);
    expect(fullXml).toMatch(/^<candidate_profile>/);
    expect(fullXml).toMatch(/<\/candidate_profile>$/);
  });

  it('includes name in basic_info section', () => {
    const { sections } = buildProfileXml(fullProfile);
    expect(sections.basic_info).toContain('Alex Johnson');
  });

  it('includes GPA when includeGpa is true', () => {
    const { sections } = buildProfileXml(fullProfile, { includeGpa: true });
    expect(sections.basic_info).toContain('8.7');
  });

  it('omits GPA when includeGpa is false', () => {
    const { sections } = buildProfileXml(fullProfile, { includeGpa: false });
    expect(sections.basic_info).not.toContain('8.7');
  });

  it('respects defaultSharePreferences.includeGpa when no override', () => {
    // fullProfile has includeGpa: true by default
    const { sections } = buildProfileXml(fullProfile);
    expect(sections.basic_info).toContain('8.7');

    // minimalProfile has includeGpa: false
    const minimal = buildProfileXml(minimalProfile);
    expect(minimal.sections.basic_info).not.toContain('gpa');
  });

  it('includes project IDs as XML attributes', () => {
    const { sections } = buildProfileXml(fullProfile);
    expect(sections.projects).toContain('id="proj-001"');
  });

  it('includes experience IDs as XML attributes', () => {
    const { sections } = buildProfileXml(fullProfile);
    expect(sections.experience).toContain('id="exp-001"');
  });

  it('handles minimal profile without errors', () => {
    expect(() => buildProfileXml(minimalProfile)).not.toThrow();
  });

  it('escapes XML special characters in profile data', () => {
    const profile = {
      ...minimalProfile,
      name: 'O\'Brien & Associates',
      skills: [],
      projects: [],
      experience: [],
      achievements: [],
    };
    const { sections } = buildProfileXml(profile);
    expect(sections.basic_info).toContain('&apos;');
    expect(sections.basic_info).toContain('&amp;');
  });

  it('handles empty projects and experience arrays', () => {
    const { sections } = buildProfileXml(minimalProfile);
    expect(sections.projects).toBeDefined();
    expect(sections.experience).toBeDefined();
  });

  it('includes tech stack in project section', () => {
    const { sections } = buildProfileXml(fullProfile);
    expect(sections.projects).toContain('Node.js');
    expect(sections.projects).toContain('Redis');
  });

  it('includes company name in experience section', () => {
    const { sections } = buildProfileXml(fullProfile);
    expect(sections.experience).toContain('TechCorp');
  });
});
