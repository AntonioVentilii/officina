import { describe, expect, test } from 'bun:test';
import { overviewNotes, REVIEW_SCOPE_RULE } from '../src/github-feedback';

describe('overviewNotes', () => {
  test('keeps the builder within the approved spec and ends with the review', () => {
    const notes = overviewNotes(
      'Review',
      'copilot-pull-request-reviewer[bot]',
      '  Needs a closer look: rename the key.  \n'
    );
    expect(notes).toContain(REVIEW_SCOPE_RULE);
    expect(notes).toContain('@copilot-pull-request-reviewer[bot]');
    expect(notes.endsWith('Needs a closer look: rename the key.')).toBe(true);
  });
});
