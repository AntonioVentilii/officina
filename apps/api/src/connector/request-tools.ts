import { ACTION_LABELS, INPUT_LIMITS, allowedActions, heldForOwner, taskUrl } from '@officina/core';
import { loadBoardTask, type MemberProject } from '@officina/db';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequestAs } from '../requests';
import { PROJECT, projectFor, tool } from './tool';

/** The tools that open work: which projects the person has, and a new request in one of them. */
/** What a role may do, in the permission matrix's own words. */
const roleCan = (project: MemberProject) =>
  allowedActions(project)
    .map((action) => ACTION_LABELS[action])
    .join('; ');

/** What happens next to a request just opened, in words for the person who opened it. */
const afterOpening = async (
  pool: Pool,
  projectId: string,
  created: { readonly number: number; readonly stage: string }
): Promise<string> => {
  if (created.stage !== 'request')
    return 'It waits for a maintainer to accept it; then an agent writes the plan.';
  const row = await loadBoardTask(pool, projectId, created.number);
  return row && heldForOwner(row.blocked)
    ? 'It touches something only an owner may allow, so it waits for an owner to decide before any agent reads it; show_task says where it stands.'
    : 'An agent reads it now and may ask a few questions; they show up in whats_waiting_on_me and on the board.';
};

export const listProjectsTool = tool({
  name: 'list_projects',
  title: 'List my Officina projects',
  description:
    'Lists the projects the person can work on in Officina (the software workshop where agents build what people ask for), with their role in each. Call it first when you do not know which project a request belongs to.',
  input: z.object({}),
  readOnly: true,
  run: async (context) =>
    context.projects.length
      ? context.projects
          .map(
            (project) =>
              `- ${project.name} (${project.repo}): your role is ${project.role}, so you can ${roleCan(project)}.`
          )
          .join('\n')
      : 'You are not a member of any project yet. Ask an Officina owner to add you.'
});

export const openRequestTool = tool({
  name: 'open_request',
  title: 'Open a request',
  description: `Opens a new request in Officina: something to change, fix or add in a product. Agents then ask follow-up questions, write a plan for people to approve, build it and review it; people check the result before it ships.

Before calling, make sure you know, in the person's own words:
- what they want to be different, and where (which screen, page, email or message);
- why, or what problem it solves;
- what must stay as it is;
- for a bug: what they did, what they expected, what happened instead.
Ask for what is missing, one short question at a time, then write the request in plain language. Do not invent technical details or file names.

Examples:
- Change a text: title "Rename the Submit button to Send", request "On the contact form the button says Submit. It should say Send, in every language. Nothing else on the form changes."
- Report a bug: title "Profile photo does not save", request "I pick a new photo in Settings > Profile and press Save. The old photo is still there after reloading. Expected: the new photo stays."
- Ask for a feature: title "Remind people of unfinished orders", request "People forget orders they started. Send a reminder the next morning if one is unfinished. Only once per order."

After it is opened, tell the person the task link and what happens next, as the answer says: usually that an agent may ask them questions there or here (whats_waiting_on_me), or, for a request held for an owner, that it waits for an owner's decision first.`,
  input: z.object({
    project: PROJECT,
    title: z
      .string()
      .trim()
      .min(INPUT_LIMITS.title.min)
      .max(INPUT_LIMITS.title.max)
      .describe('A short imperative title, for example "Rename the Submit button to Send".'),
    request: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.request)
      .describe('What the person wants, why, and what must not change, in plain language.'),
    skip_interview: z
      .boolean()
      .optional()
      .describe(
        "true only when the person explicitly says the request is complete and needs no questions; false when they ask to be interviewed. Left out, a request from someone who may triage (a maintainer or the owner) skips the interview and anyone else's gets it."
      ),
    request_id: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.requestId)
      .optional()
      .describe(
        'A new random id for this request, sent again unchanged if this call is retried, so a retry finds the task the first call opened instead of opening a second one.'
      )
  }),
  readOnly: false,
  run: async (context, input) => {
    const project = projectFor(context, input.project);
    const created = await createRequestAs(context.pool, {
      projectId: project.id,
      memberId: context.memberId,
      via: context.via,
      title: input.title,
      request: input.request,
      interview: input.skip_interview === undefined ? undefined : !input.skip_interview,
      requestId: input.request_id
    });
    const next = await afterOpening(context.pool, project.id, created);
    return `Opened task ${created.number} in ${project.name}: ${taskUrl(context.publicUrl, project.id, created.number)}\n${next}`;
  }
});
