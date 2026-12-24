import { join } from 'node:path';
import { CODE_STANDARD_PAGE, DEFAULT_STANDARDS_DIR } from '@officina/core';

/**
 * Officina's code standard. Every role prompt ends with it: a project's own code standard, in its
 * `docs/ai/code-standard.md`, comes first, and this one holds where the project has none.
 */
export const STANDARD_PATH = join(import.meta.dir, '..', '..', '..', 'standards', 'code.md');

export const loadStandard = (path: string = STANDARD_PATH): Promise<string> =>
  Bun.file(path).text();

/** Officina's role prompts in this checkout, one `<role>.md` each. */
export const PROMPTS_DIR = join(import.meta.dir, '..', '..', '..', 'agents');

/** A role's prompt, read from a folder of role prompts (`PROMPTS_DIR` in production). */
export const loadPrompt = (promptsDir: string, role: string): Promise<string> =>
  Bun.file(join(promptsDir, `${role}.md`)).text();

/**
 * A role's system prompt followed by the standard, so every role holds the code it specs, writes,
 * reviews or learns from to the same rules, and a change to the standard becomes a new agent version.
 */
export const withStandard = (prompt: string, standard: string): string =>
  [
    prompt.trimEnd(),
    '---',
    `A project holds its own code standard as \`${CODE_STANDARD_PAGE}\` in its agent docs folder (\`${DEFAULT_STANDARDS_DIR}\` unless its Officina config names another); follow it, and the project's other agent docs pages that add what is specific to it. Where the project has no code standard of its own, follow the one below. Where sources disagree, the truth hierarchy at the end of the standard decides. Cite a rule by its number and name.`,
    standard.trim()
  ].join('\n\n');
