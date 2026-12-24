import { TASK_NUMBER_MAX, redactSecrets, type ConnectedApp } from '@officina/core';
import type { MemberProject } from '@officina/db';
import type { HandInPort } from '@officina/engine';
import type { Pool } from 'pg';
import { z } from 'zod';
import { actOnTaskAs, type TaskAction } from '../decisions';
import type { BoardViewer } from '../viewer';

/** What every tool of the connector is made of: who calls it, its arguments and its refusals. */
export interface ToolContext {
  readonly pool: Pool;
  readonly publicUrl: string;
  readonly memberId: string;
  /** The app the token was granted to, recorded on every action it takes for the member. */
  readonly via: ConnectedApp;
  readonly workspaceId: string;
  readonly projects: readonly MemberProject[];
  /** Reads a handed-in push from GitHub; absent where the GitHub App is not configured. */
  readonly github?: HandInPort | undefined;
}

/** A failure Claude should explain to the person, not a protocol error. */
export class ToolError extends Error {}

export const PROJECT = z
  .string()
  .trim()
  .min(1)
  .optional()
  .describe(
    'The project by name or repository (for example "web-app" or "acme/web-app"). Leave it out when the person belongs to one project; otherwise call list_projects and ask which one.'
  );

export const NUMBER = z
  .number()
  .int()
  .min(1)
  .max(TASK_NUMBER_MAX)
  .describe('The task number, as in "task 12".');

export const viewerFor = (context: ToolContext, project: MemberProject): BoardViewer => ({
  memberId: context.memberId,
  workspaceId: context.workspaceId,
  projectId: project.id,
  role: project.role,
  domains: project.domains
});

export const projectFor = (context: ToolContext, wanted: string | undefined): MemberProject => {
  if (context.projects.length === 0)
    throw new ToolError(
      'You are not a member of any project yet. Ask an Officina owner to add you.'
    );
  if (!wanted) {
    if (context.projects.length === 1) return context.projects[0]!;
    throw new ToolError(
      `You belong to several projects: ${context.projects.map((project) => project.name).join(', ')}. Say which one.`
    );
  }
  const key = wanted.toLowerCase();
  const found = context.projects.find(
    (project) =>
      project.name.toLowerCase() === key ||
      project.repo.toLowerCase() === key ||
      project.repo.toLowerCase().endsWith(`/${key}`) ||
      project.id === wanted
  );
  if (!found)
    throw new ToolError(
      `No project called "${wanted}". Yours: ${context.projects.map((project) => project.name).join(', ')}.`
    );
  return found;
};

/** Takes one action on a task of the named project, as the member, through the connector. */
export const actOnTaskFor = async (
  context: ToolContext,
  input: { readonly project?: string | undefined; readonly number: number },
  action: TaskAction
): Promise<MemberProject> => {
  const project = projectFor(context, input.project);
  await actOnTaskAs(context.pool, {
    projectId: project.id,
    memberId: context.memberId,
    via: context.via,
    number: input.number,
    action
  });
  return project;
};

interface Tool<T extends z.ZodType> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly input: T;
  readonly readOnly: boolean;
  /** Whether a call can set off what cannot be taken back, such as an approval that merges. */
  readonly destructive?: boolean;
  run(context: ToolContext, input: z.infer<T>): Promise<string>;
}

export type Outcome = { readonly text: string; readonly isError: boolean };

/** A tool whose `call` checks the raw arguments against its own schema before running it. */
export const tool = <T extends z.ZodType>(definition: Tool<T>) => ({
  ...definition,
  call: async (context: ToolContext, args: unknown): Promise<Outcome> => {
    const parsed = definition.input.safeParse(args ?? {});
    if (!parsed.success)
      return {
        text: parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
          .join('; '),
        isError: true
      };
    // Whatever a task holds, nothing shaped like a secret leaves Officina through Claude.
    return { text: redactSecrets(await definition.run(context, parsed.data)), isError: false };
  }
});
