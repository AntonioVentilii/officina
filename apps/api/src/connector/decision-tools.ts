import { CHECK_OUTCOMES, CHECK_OUTCOME_LABELS, INPUT_LIMITS, taskUrl } from '@officina/core';
import { z } from 'zod';
import { taskView, type TaskView } from '../board';
import { checklistCheckSchema, recordCheckAs } from '../checks';
import { commentAs } from '../comments';
import { actOnTaskAs, type TaskAction } from '../decisions';
import { NUMBER, PROJECT, ToolError, actOnTaskFor, projectFor, tool, viewerFor } from './tool';

/** The member a question is handed to, named as `show_task` lists whom it can be handed to. */
const handTarget = (
  task: TaskView,
  name: string,
  boardUrl: string
): { readonly id: string; readonly name: string } => {
  if (!task.blocked || !task.actions.includes('hand_question'))
    throw new ToolError(
      `Task ${task.number} has no question an owner can hand on: only an owner hands one, and only while it waits for an answer.`
    );
  const wanted = name.toLocaleLowerCase();
  const matches = task.blocked.handTo.filter(
    (member) => member.name.toLocaleLowerCase() === wanted
  );
  const [match] = matches;
  if (match && matches.length === 1) return match;
  if (match)
    throw new ToolError(
      `More than one member who can take it is called ${match.name}: pick which one on the task's page, ${boardUrl}`
    );
  const who = task.blocked.handTo.map((member) => member.name).join(', ');
  throw new ToolError(
    who
      ? `"${name}" does not name one member who can take it. It can be handed to: ${who}.`
      : 'Nobody else in the project can take this question.'
  );
};

/** What each decision of the `review` tool does: an approval from Claude is only proposed. */
const REVIEW_ACTIONS: Readonly<
  Record<'approve' | 'changes' | 'keep_whole', (note: string) => TaskAction>
> = {
  approve: () => ({ type: 'propose_approval' }),
  changes: (note) => ({ type: 'changes', note }),
  keep_whole: () => ({ type: 'keep_whole' })
};

const REVIEW_OUTCOMES: Readonly<Record<keyof typeof REVIEW_ACTIONS, string>> = {
  approve:
    "Approval proposed: it counts once you confirm it on the task's page on the board, with the approve button where it says it is your turn, and where you can also discard it.",
  changes: 'Changes requested; the agents work on it again.',
  keep_whole: 'Kept as one task; the agents write one plan for it.'
};

export const answerQuestionTool = tool({
  name: 'answer_question',
  title: 'Answer a question',
  description:
    'Answers the open question an agent asked on a task (show_task shows it). When the person picks one of the options the question offers, pass its letter as `option`, plus anything they added as `answer`; otherwise pass their answer in their words. If they are unsure, it is fine to answer "I don\'t know, choose what is simplest". The agent resumes as soon as it is answered.',
  input: z.object({
    project: PROJECT,
    number: NUMBER,
    option: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.option)
      .optional()
      .describe('The letter of the option the person chose, as show_task lists it ("a", "b").'),
    version: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'With option: the version show_task gives with the options, so the choice answers the question the person saw.'
      ),
    answer: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.answer)
      .optional()
      .describe('The answer in plain language, or a note on the chosen option.')
  }),
  readOnly: false,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    if (!input.option && !input.answer)
      throw new ToolError('Pass the chosen option, the answer in words, or both.');
    await actOnTaskAs(context.pool, {
      projectId: project.id,
      memberId: context.memberId,
      via: context.via,
      number: input.number,
      action: {
        type: 'answer',
        text: input.answer ?? '',
        option: input.option,
        version: input.version
      }
    });
    return `Answered; the work on task ${input.number} continues: ${taskUrl(context.publicUrl, project.id, input.number)}`;
  }
});

export const commentTool = tool({
  name: 'comment',
  title: 'Comment on a task',
  description:
    "Adds a comment to a task's conversation, for context, a screenshot description or a correction. Agents read comments as information. To answer an open question use answer_question instead, so the work resumes.",
  input: z.object({
    project: PROJECT,
    number: NUMBER,
    text: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.comment)
      .describe('The comment, in plain language.')
  }),
  readOnly: false,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    await commentAs(context.pool, {
      projectId: project.id,
      memberId: context.memberId,
      via: context.via,
      number: input.number,
      text: input.text
    });
    return `Comment added to task ${input.number}: ${taskUrl(context.publicUrl, project.id, input.number)}`;
  }
});

export const checkItemTool = tool({
  name: 'check_item',
  title: 'Record a check of one item',
  description: `Records what was found for one item of the list of what to check, while a result waits to be checked. It is recorded as the person, "via Claude", and shows on the board, in the task's timeline and in the checklist on the pull request.

Call it once an item was really checked, by the person or by you for them, never ahead: "ok" when it holds, "problem" when it does not, "partial" when only part of it was checked. The evidence says how it was checked and what was seen, in one line: "read in the diff", "curl on both addresses answers 200", "compared with Antonio's comment on the task", and for "partial" what is still open. Send it again with a new outcome when a fix changes it; the earlier check stays in the history. Checks never approve: the person still decides with review.`,
  input: z.object({
    project: PROJECT,
    number: NUMBER,
    item: z
      .number()
      .int()
      .min(1)
      .describe("The item's number in the list show_task gives, from 1."),
    outcome: z.enum(CHECK_OUTCOMES),
    evidence: checklistCheckSchema.shape.evidence
  }),
  readOnly: false,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    const { recorded } = await recordCheckAs(context.pool, {
      projectId: project.id,
      memberId: context.memberId,
      number: input.number,
      item: input.item,
      outcome: input.outcome,
      evidence: input.evidence,
      via: context.via
    });
    const said = recorded ? 'Recorded' : 'Already recorded, nothing new';
    return `${said}: item ${input.item} of task ${input.number}, ${CHECK_OUTCOME_LABELS[input.outcome]}. ${taskUrl(context.publicUrl, project.id, input.number)}`;
  }
});

export const reviewTool = tool({
  name: 'review',
  title: 'Propose an approval or ask for changes',
  description: `Records the person's decision at one of the two moments people decide:
- a plan to approve (before anything is built);
- a result to check (after it is built), the "Looks good" button.
A plan may be a proposed split: sub-tasks instead of one change. Approving it opens them, each with its own plan to approve later.
"approve" from here is only a proposal: it waits on the board until the person confirms it there with the approve button in the box on the task's page that says it is their turn ("Approve plan" or "Looks good"), or discards it, and only then counts, sends the plan to be built or the result towards merging. Tell them so and give them the task link.
"changes" sends it back to the agents with the note, which must say what is wrong or missing; for a proposed split, what to change in it (titles, scopes, order, a piece to add or drop).
"keep_whole", only for a proposed split, sends it back for one plan: the request is built as one task. It acts at once.

Always call show_task first, show the person the plan or the list of what to check, and only approve when they say they read the plan or checked the items. Record each item checked with check_item before; an item left unchecked shows as not checked on the pull request. Never approve on their behalf without that.`,
  input: z.object({
    project: PROJECT,
    number: NUMBER,
    decision: z.enum(['approve', 'changes', 'keep_whole']),
    note: z
      .string()
      .trim()
      .max(INPUT_LIMITS.note)
      .optional()
      .describe('Required for "changes": what is wrong, in plain language.')
  }),
  readOnly: false,
  destructive: true,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    if (input.decision === 'changes' && !input.note)
      throw new ToolError('Say what should change: the note is required to ask for changes.');
    await actOnTaskAs(context.pool, {
      projectId: project.id,
      memberId: context.memberId,
      via: context.via,
      number: input.number,
      action: REVIEW_ACTIONS[input.decision](input.note ?? '')
    });
    const outcome = REVIEW_OUTCOMES[input.decision];
    return `${outcome} Task ${input.number}: ${taskUrl(context.publicUrl, project.id, input.number)}`;
  }
});

export const handQuestionTool = tool({
  name: 'hand_question',
  title: 'Hand a question to another member',
  description:
    "Hands the open question on a task to one other member of the project, who then sees it in whats_waiting_on_me and on the board and answers it; owners can still answer it too. Use it when the question is someone else's to answer, for example a product decision for whoever holds the product domain. Only an owner may hand a question on, and only to a member who may answer questions and read the task: show_task lists who can take it. It acts at once and is recorded in the task's activity. Call show_task first to check the task and the person's choice.",
  input: z.object({
    project: PROJECT,
    number: NUMBER,
    member: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.memberName)
      .describe('The name of the member to hand it to, as show_task lists them.')
  }),
  readOnly: false,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    const task = await taskView(context.pool, viewerFor(context, project), input.number);
    if (!task) throw new ToolError(`There is no task ${input.number} in ${project.name}.`);
    const url = taskUrl(context.publicUrl, project.id, input.number);
    const to = handTarget(task, input.member, url);
    await actOnTaskFor(context, input, { type: 'hand_question', memberId: to.id });
    return `Handed to ${to.name}: the question on task ${input.number} now waits on them, in their whats_waiting_on_me and on the board. ${url}`;
  }
});
