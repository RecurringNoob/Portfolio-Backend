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


describe('buildProfileXml() — data hygiene', () => {
  const base = {
    name: 'Alex Johnson', headline: 'Dev',
    education: { degree: 'BSc', institution: 'Uni', duration: '2020-2024' },
    links: { github: 'https://github.com/alex', linkedin: '#', portfolio: '' },
    skills: ['Node.js'],
    projects: [{
      id: 'proj-001', title: 'CampusChat', period: '2024', role: 'Dev', tech: ['Node.js'],
      description: 'd', aliases: ['Campus Chat'], metrics: ['Latency: <200ms', 'Build: 4 months'],
      repoUrl: '#', liveUrl: 'https://demo.example.com',
    }],
    experience: [], achievements: [],
    preferences: { targetRoles: ['Backend'], targetIndustries: [], openToRelocation: null },
    defaultSharePreferences: {},
  };

  it('omits placeholder links ("#", empty) but keeps real ones', () => {
    const { fullXml } = buildProfileXml(base);
    expect(fullXml).toContain('<github>https://github.com/alex</github>');
    expect(fullXml).not.toContain('<linkedin>');
    expect(fullXml).not.toContain('<portfolio>');
  });

  it('does not coerce an unknown relocation preference to false', () => {
    const { sections } = buildProfileXml(base);
    expect(sections.preferences).toContain('<targetRoles>Backend</targetRoles>');
    expect(sections.preferences).not.toContain('openToRelocation');
    expect(sections.preferences).not.toContain('targetIndustries'); // empty -> omitted
  });

  it('still reports an explicit relocation preference', () => {
    const { sections } = buildProfileXml({ ...base, preferences: { openToRelocation: true } });
    expect(sections.preferences).toContain('<openToRelocation>true</openToRelocation>');
  });

  it('exposes aliases, metrics and live URL; drops a "#" repoUrl', () => {
    const { sections } = buildProfileXml(base);
    expect(sections.projects).toContain('<aliases>Campus Chat</aliases>');
    expect(sections.projects).toContain('<metrics>Latency: &lt;200ms; Build: 4 months</metrics>');
    expect(sections.projects).toContain('<liveUrl>https://demo.example.com</liveUrl>');
    expect(sections.projects).not.toContain('<repoUrl>');
  });

  it('omits the preferences section entirely when nothing is set', () => {
    const { sections } = buildProfileXml({ ...base, preferences: { openToRelocation: null } });
    expect(sections.preferences).toBeUndefined();
  });
});

describe('buildProfileXml(): accomplishments reach the model', () => {
  const profile = {
    name: 'A', headline: 'B', education: { degree: 'D', institution: 'I', duration: '2023–2027' },
    skills: ['Node.js'],
    projects: [
      { id: 'proj-001', title: 'P1', tech: ['React'], description: 'short', starBullets: ['Built <fast> sync & drift correction.', 'Second thing.'] },
      { id: 'proj-002', title: 'P2', tech: ['Go'], description: 'no bullets here' },
    ],
    experience: [{ id: 'exp-001', title: 'T', company: 'C', duration: '1', tech: [], description: 'd', starBullets: ['Validated input with Zod.'] }],
    achievements: [],
  };

  it('sends project and role starBullets as <highlights>, escaped', () => {
    const { sections } = buildProfileXml(profile);
    expect(sections.projects).toContain('<highlights>');
    expect(sections.projects).toContain('<item>Built &lt;fast&gt; sync &amp; drift correction.</item>');
    expect(sections.projects).toContain('<item>Second thing.</item>');
    expect(sections.experience).toContain('<item>Validated input with Zod.</item>');
  });

  it('writes no empty <highlights> for items without bullets', () => {
    const { sections } = buildProfileXml(profile);
    const second = sections.projects.split('<project id="proj-002">')[1];
    expect(second).not.toContain('highlights');
  });

  it('highlights text counts when ranking sections for a question', async () => {
    const { scoreSection } = await import('../../../src/utils/relevance.js');
    const { sections } = buildProfileXml(profile);
    expect(scoreSection(sections.experience, 'does he validate input with zod')).toBeGreaterThan(0.5);
  });
});
