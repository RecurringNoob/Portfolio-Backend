/**
 * tests/unit/utils/relevance.test.js
 * Unit tests for src/utils/relevance.js
 */

import { describe, it, expect } from '@jest/globals';
import { tokenize, scoreSection, reorderSections } from '../../../src/utils/relevance.js';

describe('tokenize()', () => {
  it('converts to lowercase', () => {
    expect(tokenize('Node.js Python')).toContain('node.js');
    expect(tokenize('Node.js Python')).toContain('python');
  });

  it('handles tech-name special chars (dots, dashes, plus, hash)', () => {
    const tokens = tokenize('node.js c++ c# socket.io .net');
    expect(tokens).toContain('node.js');
    expect(tokens).toContain('c++');
    expect(tokens).toContain('c#');
    expect(tokens).toContain('socket.io');
    expect(tokens).toContain('.net');
  });

  it('filters terms shorter than 2 characters', () => {
    const tokens = tokenize('a b cd ef');
    expect(tokens).not.toContain('a');
    expect(tokens).not.toContain('b');
    expect(tokens).toContain('cd');
  });

  it('returns empty array for empty input', () => {
    expect(tokenize('')).toEqual([]);
    expect(tokenize(null)).toEqual([]);
    expect(tokenize(undefined)).toEqual([]);
  });

  it('handles multiple spaces and punctuation', () => {
    const tokens = tokenize('has   Redis,  MongoDB  experience');
    expect(tokens).toContain('redis');
    expect(tokens).toContain('mongodb');
    expect(tokens).toContain('experience');
  });
});

describe('scoreSection()', () => {
  it('returns 0 for no query term overlap', () => {
    const score = scoreSection('<skills>Node.js Redis</skills>', 'Python FastAPI');
    expect(score).toBe(0);
  });

  it('returns 1 for full overlap (all query terms found)', () => {
    const score = scoreSection('<skills>Node.js Redis MongoDB</skills>', 'Node.js Redis');
    expect(score).toBe(1);
  });

  it('returns partial score for partial overlap', () => {
    const score = scoreSection('<skills>Node.js Python</skills>', 'Node.js Java');
    // 1 of 2 query terms match → 0.5
    expect(score).toBeCloseTo(0.5);
  });

  it('returns 0 for empty query', () => {
    expect(scoreSection('<skills>Node.js</skills>', '')).toBe(0);
  });

  it('is case-insensitive', () => {
    const score = scoreSection('<skills>NODE.JS</skills>', 'node.js');
    expect(score).toBe(1);
  });
});

describe('reorderSections()', () => {
  const sections = {
    basic_info: '<basic_info><name>Alex</name><education>B.Tech</education></basic_info>',
    skills: '<skills>Node.js, Redis, MongoDB, Python</skills>',
    projects: '<projects><project id="proj-001"><title>CampusChat</title><tech>Node.js, Redis</tech></project></projects>',
    experience: '<experience><role id="exp-001"><title>Software Engineering Intern</title><company>TechCorp</company><tech>Python, FastAPI</tech></role></experience>',
    achievements: '<achievements><item>Top 5% Codeforces</item></achievements>',
  };

  it('returns mostRelevant and fullProfile strings', () => {
    const result = reorderSections(sections, 'Node.js backend', 0.2);
    expect(typeof result.mostRelevant).toBe('string');
    expect(typeof result.fullProfile).toBe('string');
    expect(result.scores).toBeDefined();
  });

  it('includes high-scoring sections in mostRelevant', () => {
    const result = reorderSections(sections, 'Node.js backend', 0.0);
    // skills and projects both mention node.js — must appear in mostRelevant
    expect(result.mostRelevant).toContain('Node.js');
  });

  it('fullProfile contains all sections regardless of score', () => {
    const result = reorderSections(sections, 'Node.js', 0.99); // very high threshold
    // mostRelevant may be empty, but fullProfile still has everything
    expect(result.fullProfile).toContain('CampusChat');
    expect(result.fullProfile).toContain('TechCorp');
  });

  it('returns empty mostRelevant when no section meets threshold', () => {
    const result = reorderSections(sections, 'Node.js', 1.1); // impossible threshold
    expect(result.mostRelevant).toBe('');
  });

  it('scores map contains an entry for each section', () => {
    const result = reorderSections(sections, 'Python', 0.2);
    expect(Object.keys(result.scores)).toEqual(expect.arrayContaining(Object.keys(sections)));
  });

  it('higher-scoring sections appear before lower-scoring in mostRelevant', () => {
    // Python is in both skills and experience; check ordering
    const result = reorderSections(sections, 'Python FastAPI PostgreSQL', 0.0);
    const experiencePos = result.mostRelevant.indexOf('FastAPI');
    const skillsPos = result.mostRelevant.indexOf('Node.js');
    // experience section has more query term matches → should appear before skills
    expect(experiencePos).toBeLessThan(skillsPos);
  });
});
