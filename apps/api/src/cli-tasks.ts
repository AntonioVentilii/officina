import type { Pool } from 'pg';
import { githubClient, required } from './cli-clients';
import { taskActionFor } from './cli-decisions';
import { checked, need, taskNumber, type CommandFlags } from './cli-flags';
import { USAGE } from './cli-usage';
import { actOnTask } from './decisions';
import { describeTask, listTasksText } from './describe-task';
import { handIn, handInSchema } from './hand-in';
import { linkTask } from './link-task';
import { createRequest, requestTextSchema } from './requests';
import { TaskCommandError } from './task-errors';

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

const createTask = async ({ pool, flags }: CommandInput) => {
  const { number, stage } = await createRequest(pool, {
    ...targetOf(flags),
    ...checked(
      requestTextSchema,
      { title: need(flags.title, 'title'), request: need(flags.request, 'request') },
      { title: 'title', request: 'request' }
    ),
    skipInterview: flags['skip-interview'] || (flags.interview ? false : undefined)
  });
  console.log(
    stage === 'request'
      ? `Created task #${number}. The interviewer asks follow-up questions first: answer with task answer --number ${number} --text "...", or skip with task submit --number ${number}.`
      : `Created task #${number} (${stage}). Next: task accept --number ${number}`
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
  const written = checked(
    handInSchema,
    { prTitle: need(flags.title, 'title'), prBody: flags.body, verified: flags.checked },
    { prTitle: 'title', prBody: 'body', verified: 'checked' }
  );
  const { stage, pullRequest } = await handIn(pool, githubClient(), {
    ...targetOf(flags),
    number: numberOf(flags),
    ...written,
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
