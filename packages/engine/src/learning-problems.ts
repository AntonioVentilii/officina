import {
  computeLane,
  editsProject,
  isAgentDocsPath,
  isStandardsPage,
  type AgentOutput,
  type ProjectConfig
} from '@officina/core';
import type { LearningRow } from '@officina/db';
import type { GitHubClient } from '@officina/github';
import { isRunnerRole, loadPrompt, type RunnerRole } from '@officina/runner';

type Learning = AgentOutput<'learner'>['learnings'][number];

interface EditCheckInput {
  readonly deps: {
    /** Officina's own role prompts; without them an edit to one is not checked against its text. */
    readonly promptsDir?: string | undefined;
    readonly github: Pick<GitHubClient, 'readFile'>;
  };
  readonly repoRef: { installationId: number; repo: string };
  readonly branch: string;
  readonly config: ProjectConfig;
}

const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1;

/**
 * One target per file, so the board and the pull request say what kind of doc changes. A tool layer
 * such as CLAUDE.md is a pointer to the entry document and takes no rule at all.
 */
const targetProblem = (config: ProjectConfig, { target, edit }: Learning): string | null => {
  const { file } = edit;
  const agentDocs = isAgentDocsPath(config, file);
  const standards = isStandardsPage(config, file);
  if (target === 'docs' && !standards) {
    return `docs edits go to ${config.docs.entry} or a page under ${config.docs.standards.dir}/, not ${file}${agentDocs ? ', a pointer to the entry document' : '; use target project'}`;
  }
  if (target === 'project' && agentDocs) {
    return `${file} is part of the agent docs; ${standards ? 'use target docs' : 'it is a pointer to the entry document and takes no rule'}`;
  }
  return null;
};

/** What is wrong with where an edit to the project goes, whatever it says. */
const projectFileProblem = (config: ProjectConfig, learning: Learning): string | null => {
  const { file } = learning.edit;
  if (!file.endsWith('.md') || file.startsWith('/') || file.includes('..')) {
    return `project edits go to a Markdown file in the repository, not ${file}`;
  }
  const wrongTarget = targetProblem(config, learning);
  if (wrongTarget) return wrongTarget;
  return computeLane([file], config.laneMatcher) === 'red' ? `${file} is a protected path` : null;
};

/** Why the text to replace cannot be, in the file as it is now. */
const findProblem = (content: string, { file, find }: Learning['edit']): string | null => {
  if (!find) return null;
  const found = occurrences(content, find);
  return found === 1
    ? null
    : `the text to replace must appear exactly once in ${file}, it appears ${found} times`;
};

const projectEditProblem = async (
  input: EditCheckInput,
  learning: Learning
): Promise<string | null> => {
  const misplaced = projectFileProblem(input.config, learning);
  if (misplaced) return misplaced;
  const { edit } = learning;
  const current = await input.deps.github.readFile({
    ...input.repoRef,
    path: edit.file,
    branch: input.branch
  });
  if (current) return findProblem(current.text, edit);
  return edit.find ? `${edit.file} does not exist, so there is nothing to replace` : null;
};

const agentEditProblem = async (
  promptsDir: string | undefined,
  { edit }: Learning
): Promise<string | null> => {
  const role = /^agents\/([a-z_]+)\.md$/.exec(edit.file)?.[1];
  if (!role || !isRunnerRole(role)) {
    return `agent edits go to agents/<role>.md for a known role, not ${edit.file}`;
  }
  if (!promptsDir) return null;
  const prompt = await loadPrompt(promptsDir, role).catch(() => null);
  return prompt === null ? null : findProblem(prompt, edit);
};

/**
 * Checks each proposed edit can be applied exactly as written, so what people accept is what
 * lands: it is Markdown outside protected paths, and a file with text to replace exists and holds it
 * exactly once. An edit with nothing to replace may add a new file.
 */
export const learningProblems =
  (input: EditCheckInput) =>
  async (output: AgentOutput<RunnerRole>): Promise<string[]> => {
    const problems: string[] = [];
    const { learnings } = output as AgentOutput<'learner'>;
    for (const [index, learning] of learnings.entries()) {
      const problem = editsProject(learning.target)
        ? await projectEditProblem(input, learning)
        : await agentEditProblem(input.deps.promptsDir, learning);
      if (problem) problems.push(`learnings.${index}: ${problem}`);
    }
    return problems;
  };

/** A rewrite returns the one learning it was given, or none; the edit is checked like any other. */
export const rewriteProblems =
  (learning: LearningRow, checkEdits: ReturnType<typeof learningProblems>) =>
  async (output: AgentOutput<RunnerRole>): Promise<string[]> => {
    const { learnings } = output as AgentOutput<'learner'>;
    const problems: string[] = [];
    if (learnings.length > 1)
      problems.push('learnings: return this one learning rewritten, or none');
    if (learnings.some((item) => item.target !== learning.target))
      problems.push(`learnings.0: keep the target ${learning.target}`);
    if (learnings.some((item) => item.edit.file !== learning.file))
      problems.push(`learnings.0: keep the file ${learning.file}`);
    return [...problems, ...(await checkEdits(output))];
  };
