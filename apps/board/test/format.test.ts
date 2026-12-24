// The board's own types are the browser's; its tests run under Bun.
/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { ago, duration, initials, since, tokenParts } from '../src/lib/format';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

describe('relative times', () => {
  test('ago says how long ago a time passed', () => {
    expect(ago(at(-5 * 60_000), NOW)).toBe('5 minutes ago');
    expect(ago(at(-26 * 3_600_000), NOW)).toBe('yesterday');
    expect(ago(at(-10_000), NOW)).toBe('just now');
    expect(ago(null, NOW)).toBe('');
  });

  test('only whole minutes, hours and days have passed, in words as in short', () => {
    const passed: [number, string, string][] = [
      [119_000, '1 minute ago', '1m'],
      [59.9 * 60_000, '59 minutes ago', '59m'],
      [1.9 * 3_600_000, '1 hour ago', '1h'],
      [23.9 * 3_600_000, '23 hours ago', '23h'],
      [47 * 3_600_000, 'yesterday', '1d'],
      [48 * 3_600_000, '2 days ago', '2d']
    ];
    for (const [ms, words, short] of passed) {
      expect(ago(at(-ms), NOW)).toBe(words);
      expect(since(at(-ms), NOW)).toBe(short);
    }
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
