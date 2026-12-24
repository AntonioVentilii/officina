/** A list as a sentence reads it: "a", "a and b", "a, b and c". */
export const listInWords = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** The day in UTC, as `2026-11-20`. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** The minute in UTC, as `2026-11-20 12:35 UTC`. */
export const utcMinute = (at: Date): string =>
  `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
