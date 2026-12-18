import { normalizeCitations, stripCitations } from '../../../src/services/sources.js';

describe('normalizeCitations', () => {
  it('splits grouped tags so they are stripped from the visible reply', () => {
    const raw = normalizeCitations('Built with Docker [proj-001, proj-007] and Node [skills, exp-001].');
    expect(raw).toBe('Built with Docker [proj-001][proj-007] and Node [skills][exp-001].');
    expect(stripCitations(raw)).toBe('Built with Docker and Node.');
  });

  it('handles ranges and leaves single tags alone', () => {
    expect(normalizeCitations('x [proj-001 through proj-017, proj-019] y [skills]'))
      .toBe('x [proj-001][proj-017][proj-019] y [skills]');
  });

  it('does not touch ordinary brackets', () => {
    expect(normalizeCitations('see [the docs] and [1, 2]')).toBe('see [the docs] and [1, 2]');
  });
});
