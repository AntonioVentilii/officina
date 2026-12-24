import { TERMINAL_STAGES } from '@officina/core';
import { loadBoardTask } from '@officina/db';
import { taskPrTemplate } from '@officina/engine';
import { z } from 'zod';
import { boardView, taskView } from '../board';
import { reviewFindingsFor } from '../review-findings';
import { viewerOf } from '../viewer';
import { cardLine, taskText } from './task-text';
import {
  NO_PROJECTS,
  NUMBER,
  PROJECT,
  ToolError,
  noSuchTask,
  projectFor,
  tool,
  type ToolContext
} from './tool';

/** The tools that read: what waits on the person, what is in progress, one task in full. */
/**
 * For whoever may claim or hand in the build: the template the pull request body is written in,
 * read as `hand_in_build` reads it, so it is named exactly when a hand-in takes a body.
 */
const templateLines = async (
  context: ToolContext,
  task: { readonly projectId: string; readonly number: number; readonly actions: readonly string[] }
): Promise<string[]> => {
  const { github } = context;
  if (!github || (!task.actions.includes('claim') && !task.actions.includes('hand_in'))) return [];
  const row = await loadBoardTask(context.pool, task.projectId, task.number);
  const template = row ? await taskPrTemplate(context.pool, github, row.id) : null;
  return template
    ? [
        '',
        `Pull request template: \`${template.path}\` on the default branch. Write hand_in_build's pr_body in it, keeping every heading.`
      ]
    : [];
};

export const whatsWaitingOnMeTool = tool({
  name: 'whats_waiting_on_me',
  title: 'What is waiting on me',
  description:
    'Lists every task where it is the person\'s turn: questions from agents to answer, plans to approve, results to check, and merges, including a learning pull request a finished task left open. This is the yellow "waiting on you" block on the board. Call it when the person asks what they need to do, or after a while to see if an agent asked something.',
  input: z.object({
    project: PROJECT.describe('Only this project; leave it out to look at all of them.')
  }),
  readOnly: true,
  run: async (context, input) => {
    if (context.projects.length === 0) throw new ToolError(NO_PROJECTS);
    const projects = input.project ? [projectFor(context, input.project)] : context.projects;
    const sections: string[] = [];
    for (const project of projects) {
      const mine = (await boardView(context.pool, viewerOf(context, project))).filter(
        (card) => card.waitingOn.me
      );
      if (mine.length)
        sections.push(
          `${project.name}:\n${mine.map((card) => cardLine(context, project, card)).join('\n')}`
        );
    }
    return sections.length
      ? `${sections.join('\n\n')}\n\nUse show_task to see what each one needs, with the options and previews of any question.`
      : 'Nothing is waiting on you. Agents keep working; new questions and checks appear here.';
  }
});

export const listTasksTool = tool({
  name: 'list_tasks',
  title: 'List the tasks in progress',
  description:
    "Lists every task in progress in a project, whoever asked for it: its number, title, who requested it and what it waits for now. Every member of a project sees all of its work. Use it when the person asks what the team is working on or how something is going; use whats_waiting_on_me for what needs them, and show_task for one task's detail.",
  input: z.object({ project: PROJECT }),
  readOnly: true,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    const open = (await boardView(context.pool, viewerOf(context, project))).filter(
      (card) => !TERMINAL_STAGES.has(card.stage)
    );
    return open.length
      ? `${project.name}, ${open.length} in progress:\n${open.map((card) => cardLine(context, project, card)).join('\n')}`
      : `Nothing is in progress in ${project.name}. Open a request with open_request.`;
  }
});

export const showTaskTool = tool({
  name: 'show_task',
  title: 'Show a task',
  description:
    'Shows one task: where it is, whose turn it is, the request, any open question with the options it offers and a preview of each, the plan, what to check, what the reviewer agents found on the latest build (to whoever sees agent runs or may build the task) and the conversation. When the reviewers sent a build back, it says so where it says what the task waits for, and their findings, with file and line, are what to fix before handing it in again. Use it before answering, approving or asking for changes, and summarise it for the person in plain words. When a question offers options, show the person what each one would look like (the wording side by side, the example or mock rendered as a visual, the link) before they choose.',
  input: z.object({ project: PROJECT, number: NUMBER }),
  readOnly: true,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    const viewer = viewerOf(context, project);
    const task = await taskView(context.pool, viewer, input.number);
    const row = await loadBoardTask(context.pool, project.id, input.number);
    if (!task || !row) throw noSuchTask(project, input.number);
    const reviews = await reviewFindingsFor(context.pool, viewer, row);
    const template = await templateLines(context, {
      projectId: project.id,
      number: task.number,
      actions: task.actions
    });
    return taskText(context, project, task, { reviews, template });
  }
});
