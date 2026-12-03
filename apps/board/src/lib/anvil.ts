import favicon from '../../static/favicon.svg?raw';

/**
 * The anvil, drawn once in the favicon (the README shows it too) and read from there by every mark
 * that draws it (the logo, the builder's mark, the stamp), so none can drift. On a 32 unit grid.
 */
const found = /<path\b[^>]*?\sd\s*=\s*(["'])(.+?)\1/.exec(favicon)?.[2];
if (!found) throw new Error('static/favicon.svg has no anvil path');

export const ANVIL: string = found;
