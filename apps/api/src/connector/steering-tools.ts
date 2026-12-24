import { taskUrl } from '@officina/core';
import { z } from 'zod';
import { BY_RULE, MODEL_CHOICES, forcedTierFrom, modelLine } from '../forced-model';
import { NUMBER, PROJECT, actOn, projectFor, tool } from './tool';

/** The tools that need the right to steer the work: pausing a task, and the model it runs on. */
export const pauseTaskTool = tool({
  name: 'pause_task',
  title: 'Pause a task',
  description:
    'Pauses a task: no new agent step starts on it until someone resumes it with resume_task, and an agent step already running is stopped: its result is dropped, even if the task is resumed before the step ends, and the agents start that step again once the task is resumed. Use it to hold a task that must wait, for example until another task is merged, instead of answering its question with "wait", which sets the agent going again. An open question is kept, and nobody needs to answer it while the task is paused. Pausing needs the right to steer the work (maintainers and owners). It acts at once: it is not an approval, and nothing is confirmed on the board. Call show_task first to check the task.',
  input: z.object({ project: PROJECT, number: NUMBER }),
  readOnly: false,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    await actOn(context, project, input.number, { type: 'pause' });
    return `Paused; no new agent step starts on task ${input.number} until it is resumed (resume_task), and an agent step already running is stopped, its result dropped. Any open question is kept. ${taskUrl(context.publicUrl, project.id, input.number)}`;
  }
});

export const resumeTaskTool = tool({
  name: 'resume_task',
  title: 'Resume a task',
  description:
    'Resumes a task paused with pause_task: the agents go on with it from where they stopped, and a question still open waits again for whoever it is asked of. Resuming needs the right to steer the work (maintainers and owners). It acts at once: it is not an approval, and nothing is confirmed on the board. Call show_task first to check the task.',
  input: z.object({ project: PROJECT, number: NUMBER }),
  readOnly: false,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    await actOn(context, project, input.number, { type: 'resume' });
    return `Resumed; the work on task ${input.number} goes on from where it stopped: ${taskUrl(context.publicUrl, project.id, input.number)}`;
  }
});

export const forceModelTool = tool({
  name: 'force_model',
  title: "Force the model a task's agents run on",
  description: `Forces the model tier every agent step on a task runs on (haiku, the cheapest, sonnet, or opus, the strongest), over the tier Officina's rule picks for each step from the change (its lane, its size, what it touches, earlier failed attempts). "${BY_RULE}" gives the choice back to the rule. The rule still sets how hard each step thinks, and the code reviewer never runs below sonnet. It applies from the next agent step; a step already running keeps its model. Use it when the person asks for a stronger model on hard work or a cheaper one on simple work. Forcing needs the right to steer the work (maintainers and owners). It acts at once: it is not an approval, and nothing is confirmed on the board. Call show_task first to check the task.`,
  input: z.object({ project: PROJECT, number: NUMBER, tier: z.enum(MODEL_CHOICES) }),
  readOnly: false,
  run: async (context, input) => {
    const tier = forcedTierFrom(input.tier);
    const project = projectFor(context, input.project);
    await actOn(context, project, input.number, { type: 'force_model', tier });
    return `${modelLine(tier)}, from the next agent step on task ${input.number}: ${taskUrl(context.publicUrl, project.id, input.number)}`;
  }
});
