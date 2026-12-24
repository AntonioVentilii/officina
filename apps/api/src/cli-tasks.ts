import type { Pool } from 'pg';
import { githubClient, required } from './cli-clients';
import { taskActionFor } from './cli-decisions';
import { need, taskNumber, type CommandFlags } from './cli-flags';
import { USAGE } from './cli-usage';
import { actOnTask } from './decisions';
import { describeTask, listTasksText } from './describe-task';
import { handIn } from './hand-in';
import { linkTask } from './link-task';
import { HELD_FOR_OWNER, createRequest, heldAtOpening } from './requests';
import { TaskCommandError } from './task-errors';
import { resolveTarget } from './task-target';

/** What a command of the CLI runs with. */
export interface CommandInput {
  readonly pool: Pool;
  readonly flags: CommandFlags;
}

const targetOf = (flags: CommandFlags) => ({ repo: flags.repo, asEmail: flags.as });

const numberOf = (flags: CommandFlags) => taskNumber(need(flags.number, 'number'), 'number');

const listTasks = async ({ pool, flags }: CommandInput) =>
  console.log(await listTasksText(pool, targetOf(flags)));

const showTask = async ({ pool, flags }: CommandInput) =>
  console.log(
    await describeTask(pool, {
      ...targetOf(flags),
      number: numberOf(flags),
      consoleWorkspace: process.env.ANTHROPIC_WORKSPACE_ID
    })
  );

/** What happens next to the request just opened, with the command that moves it on. */
const afterCreating = async (
  { pool, flags }: CommandInput,
  { number, stage }: Awaited<ReturnType<typeof createRequest>>
): Promise<string> => {
  if (stage !== 'request') return `Next: task accept --number ${number}`;
  const { projectId } = await resolveTarget(pool, targetOf(flags));
  return (await heldAtOpening(pool, projectId, number))
    ? `${HELD_FOR_OWNER}; task show --number ${number} says where it stands.`
    : `The interviewer asks follow-up questions first: answer with task answer --number ${number} --text "...", or skip with task submit --number ${number}.`;
};

const createTask = async (input: CommandInput) => {
  const { pool, flags } = input;
  const created = await createRequest(pool, {
    ...targetOf(flags),
    title: need(flags.title, 'title'),
    request: need(flags.request, 'request'),
    skipInterview: flags['skip-interview'] || (flags.interview ? false : undefined)
  });
  console.log(
    `Created task #${created.number} (${created.stage}). ${await afterCreating(input, created)}`
  );
};

const linkTasks = async ({ pool, flags }: CommandInput) =>
  console.log(
    await linkTask(pool, {
      ...targetOf(flags),
      number: numberOf(flags),
      parent: flags.parent === undefined ? undefined : taskNumber(flags.parent, 'parent'),
      after: (flags.after ?? []).map((value) => taskNumber(value, 'after'))
    })
  );

const handInTask = async ({ pool, flags }: CommandInput) => {
  const { stage, pullRequest } = await handIn(pool, githubClient(), {
    ...targetOf(flags),
    number: numberOf(flags),
    prTitle: need(flags.title, 'title'),
    prBody: flags.body,
    verified: flags.checked ?? [],
    notVerified: [],
    publicUrl: required('OFFICINA_PUBLIC_URL')
  });
  console.log(
    `Task #${flags.number} handed in, now ${stage}${pullRequest ? `, pull request #${pullRequest}` : ''}.`
  );
};

/** Every other subcommand applies one decision to a task. */
const decideOnTask = async ({ pool, flags }: CommandInput, subcommand: string | undefined) => {
  const action = taskActionFor(subcommand, flags);
  if (!action) throw new TaskCommandError(USAGE);
  const result = await actOnTask(pool, { ...targetOf(flags), number: numberOf(flags), action });
  const approval =
    result.satisfied === false ? ' Approval recorded; more approvals are still needed.' : '';
  console.log(`Task #${flags.number}: ${subcommand} done, now ${result.stage}.${approval}`);
};

const TASK_COMMANDS: ReadonlyMap<string | undefined, (input: CommandInput) => Promise<void>> =
  new Map([
    ['list', listTasks],
    ['show', showTask],
    ['create', createTask],
    ['link', linkTasks],
    ['hand-in', handInTask]
  ]);

/** `task <subcommand>`: reads, opens, links or hands in a task, or applies a decision to it. */
export const taskCommand = (input: CommandInput, subcommand: string | undefined): Promise<void> => {
  const command = TASK_COMMANDS.get(subcommand);
  return command ? command(input) : decideOnTask(input, subcommand);
};
