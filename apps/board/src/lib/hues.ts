/**
 * Fucina's palette, the one place its hues are written: the board's columns (stages.ts) and the
 * agents (roles.ts) each take one, so a colour tells them apart at a glance. Yellow and red
 * are not here: they keep their one meaning on every look, waiting on you and a failure (app.css).
 */
export const HUES = {
  blue: '#4d8dff',
  violet: '#9b6bff',
  orange: '#ff5a1f',
  teal: '#14b8a0',
  green: '#2fbf5b',
  pink: '#ff4fa3',
  amber: '#ffa31a',
  cyan: '#22b8e6'
} as const;
