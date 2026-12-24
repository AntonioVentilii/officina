// The board's own types are the browser's; its tests run under Bun.
/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { ago, duration, initials, money, since, tokenParts, wordsFor } from '../src/lib/format';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

describe('relative times', () => {
  test('ago says how long ago a time passed', () => {
    expect(ago(at(-5 * 60_000), NOW)).toBe('5 minutes ago');
    expect(ago(at(-26 * 3_600_000), NOW)).toBe('yesterday');
    expect(ago(at(-10_000), NOW)).toBe('just now');
    expect(ago(null, NOW)).toBe('');
  });

  test('a time the browser clock has not reached yet reads just now, never the future', () => {
    expect(ago(at(2 * 60_000), NOW)).toBe('just now');
    expect(ago(at(3 * 86_400_000), NOW)).toBe('just now');
    expect(since(at(2 * 60_000), NOW)).toBe('now');
    expect(duration(at(2 * 60_000), null, NOW)).toBe('0s');
  });
});

describe('initials', () => {
  test('are the first and the last word of a name', () => {
    expect(initials('Antonio Ventilii')).toBe('AV');
    expect(initials('Maria Grazia Rossi')).toBe('MR');
    expect(initials('Gian Luca Bianchi')).toBe('GB');
    expect(initials('Ana Maria dos Santos')).toBe('AS');
    expect(initials('Gabriel García Márquez')).toBe('GM');
    expect(initials('  antonio   de luca ')).toBe('AL');
  });

  test('a one-word name gives one letter, and no name none', () => {
    expect(initials('Antonio')).toBe('A');
    expect(initials('   ')).toBe('');
  });
});

describe('token counts', () => {
  test('read kind by kind, in thousands and millions past a thousand', () => {
    expect(
      tokenParts({ input: 164, output: 72_500, cacheRead: 13_700_000, cacheWrite: 269_000 })
    ).toEqual(['164 in', '72.5K out', '13.7M cache read', '269K cache write']);
    expect(tokenParts({ input: 0, output: 999_960, cacheRead: 1_000, cacheWrite: 1_049 })).toEqual([
      '0 in',
      '1M out',
      '1K cache read',
      '1K cache write'
    ]);
  });

  test('a run without tokens shows none', () => {
    expect(tokenParts(null)).toEqual([]);
  });
});

describe('money', () => {
  test('is dollars and cents, and nothing where no cost is known', () => {
    expect(money(1_250)).toBe('$12.50');
    expect(money(5)).toBe('$0.05');
    expect(money(0)).toBe('$0.00');
    expect(money(null)).toBe('');
    expect(money(undefined)).toBe('');
  });
});

describe('wordsFor', () => {
  const WORDS = { expired: 'The link has expired.' };

  test('gives a known code its words', () => {
    expect(wordsFor(WORDS, 'expired', 'It failed.')).toBe('The link has expired.');
  });

  test('never shows any other text from the address, nor what every object has', () => {
    expect(wordsFor(WORDS, 'Call this number', 'It failed.')).toBe('It failed.');
    expect(wordsFor(WORDS, 'toString', 'It failed.')).toBe('It failed.');
  });
});
