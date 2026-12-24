/**
 * A value whose strings hold no NUL character. Postgres refuses it in `text` and in `jsonb`, so what
 * comes from outside loses it before its schema reads it, and no write fails half way through. In a
 * key it becomes U+FFFD instead: dropped, it would turn an unknown key into one a schema knows.
 */
export const withoutNul = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replaceAll('\u0000', '');
  if (Array.isArray(value)) return value.map(withoutNul);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key.replaceAll('\u0000', '\uFFFD'),
        withoutNul(inner)
      ])
    );
  return value;
};
