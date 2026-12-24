/**
 * A value whose strings Postgres can store: with no NUL character, which `text` and `jsonb` refuse,
 * and with U+FFFD for half of a character cut in two (an emoji, say), which `jsonb` refuses. What
 * comes from outside is cleaned so before its schema reads it, and no write fails half way through.
 * In a key a NUL becomes U+FFFD too: dropped, it would turn an unknown key into one a schema knows.
 */
export const withoutNul = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replaceAll('\u0000', '').toWellFormed();
  if (Array.isArray(value)) return value.map(withoutNul);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key.replaceAll('\u0000', '\uFFFD').toWellFormed(),
        withoutNul(inner)
      ])
    );
  return value;
};
