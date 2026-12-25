import { parseArgs } from 'node:util';
import { createGitHubClient } from '@officina/github';
import { TrialError } from '@officina/engine';
import { PROMPTS_DIR, anthropicAuthFrom } from '@officina/runner';
import { Pool } from 'pg';
import { createAgentsPort } from './engine';
import { USAGE } from './cli-usage';
import { accessLogText, invite, isAccessEventId, loginLink, membersText } from './people';
import { SetupError, addProject, resolveModels, setupAgents } from './setup';
import { isTrialCommand, trialCommand } from './trial';
import {
  TaskCommandError,
  actOnTask,
  createRequest,
  describeTask,
  forcedTierFrom,
  handIn,
  linkTask,
  listTasksText,
  type TaskAction
} from './tasks';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new SetupError(`${name} is not set`);
  return value;
};

/**
 * Arguments may arrive base64-encoded as one JSON array (`--b64 <data>`), which is how the local
 * wrapper passes text with spaces and quotes through a remote shell without any quoting surprises.
 */
export const decodeArgs = (argv: readonly string[]): string[] =>
  argv[0] === '--b64' && argv[1]
    ? (JSON.parse(Buffer.from(argv[1], 'base64').toString('utf8')) as string[])
    : [...argv];

const need = (value: string | undefined, flag: string): string => {
  if (!value) throw new TaskCommandError(`missing --${flag}\n\n${USAGE}`);
  return value;
};

/** The flags a task action may carry, as the command line gave them. */
interface ActionFlags {
  readonly note?: string | undefined;
  readonly text?: string | undefined;
  readonly reason?: string | undefined;
  readonly option?: string | undefined;
  readonly version?: string | undefined;
  readonly tier?: string | undefined;
}

/** An answer in words, or an option picked from the question as `task show` gave it. */
const answerFor = (flags: ActionFlags): TaskAction => {
  if (flags.option === undefined) return { type: 'answer', text: need(flags.text, 'text') };
  const version = Number(need(flags.version, 'version'));
  if (!Number.isInteger(version) || version < 1)
    throw new TaskCommandError('--version must be the version task show gives with the options');
  return { type: 'answer', text: flags.text ?? '', option: flags.option, version };
};

/** The `task` subcommands that apply a decision, each from the flags it takes. */
const TASK_ACTIONS: Readonly<Record<string, (flags: ActionFlags) => TaskAction>> = {
  submit: () => ({ type: 'submit' }),
  accept: () => ({ type: 'accept' }),
  claim: () => ({ type: 'claim' }),
  approve: () => ({ type: 'approve' }),
  'hand-back': () => ({ type: 'release' }),
  changes: (flags) => ({ type: 'changes', note: need(flags.note, 'note') }),
  answer: answerFor,
  decline: (flags) => ({ type: 'decline', reason: need(flags.reason, 'reason') }),
  cancel: (flags) => ({ type: 'cancel', reason: need(flags.reason, 'reason') }),
  'force-model': (flags) => ({
    type: 'force_model',
    tier: forcedTierFrom(need(flags.tier, 'tier'))
  })
};

/** The decision a `task` subcommand applies, or null for a subcommand that applies none. */
export const taskActionFor = (
  subcommand: string | undefined,
  flags: ActionFlags
): TaskAction | null => {
  // Only the table's own keys: a name like `constructor` is no subcommand.
  if (subcommand === undefined || !Object.hasOwn(TASK_ACTIONS, subcommand)) return null;
  return TASK_ACTIONS[subcommand]!(flags);
};

/** A task number a flag names, refused unless it is a positive integer. */
const taskNumber = (value: string, flag: string): number => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1)
    throw new TaskCommandError(`--${flag} must be a task number`);
  return parsed;
};

const agentsPort = () => {
  const auth = anthropicAuthFrom(process.env);
  if (!auth) {
    throw new SetupError(
      'set ANTHROPIC_FEDERATION_RULE_ID, ANTHROPIC_ORGANIZATION_ID and ANTHROPIC_SERVICE_ACCOUNT_ID (or ANTHROPIC_API_KEY)'
    );
  }
  return createAgentsPort(auth);
};

/** The GitHub App's client, for the commands that read or write GitHub. */
const githubClient = () =>
  createGitHubClient({
    appId: required('GITHUB_APP_ID'),
    privateKeyPem: required('GITHUB_APP_PRIVATE_KEY')
  });

const main = async () => {
  const { positionals, values } = parseArgs({
    args: decodeArgs(Bun.argv.slice(2)),
    allowPositionals: true,
    options: {
      workspace: { type: 'string' },
      repo: { type: 'string' },
      'owner-email': { type: 'string' },
      'owner-name': { type: 'string' },
      'config-file': { type: 'string' },
      number: { type: 'string' },
      title: { type: 'string' },
      body: { type: 'string' },
      request: { type: 'string' },
      note: { type: 'string' },
      text: { type: 'string' },
      reason: { type: 'string' },
      option: { type: 'string' },
      version: { type: 'string' },
      tier: { type: 'string' },
      as: { type: 'string' },
      email: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string' },
      domains: { type: 'string' },
      checked: { type: 'string', multiple: true },
      parent: { type: 'string' },
      after: { type: 'string', multiple: true },
      'skip-interview': { type: 'boolean' },
      interview: { type: 'boolean' },
      base: { type: 'string' },
      attempt: { type: 'string' },
      'budget-usd': { type: 'string' },
      session: { type: 'string' },
      'run-id': { type: 'string' },
      before: { type: 'string' },
      run: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  });
  // `scripts/officina` with no arguments asks for this; it needs no database.
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const [command, subcommand] = positionals;
  const pool = new Pool({ connectionString: required('DATABASE_URL') });
  const number = () => taskNumber(need(values.number, 'number'), 'number');
  const target = { repo: values.repo, asEmail: values.as };

  try {
    if (command === 'task') {
      switch (subcommand) {
        case 'list':
          console.log(await listTasksText(pool, target));
          return;
        case 'show':
          console.log(
            await describeTask(pool, {
              ...target,
              number: number(),
              consoleWorkspace: process.env.ANTHROPIC_WORKSPACE_ID
            })
          );
          return;
        case 'create': {
          const created = await createRequest(pool, {
            ...target,
            title: need(values.title, 'title'),
            request: need(values.request, 'request'),
            skipInterview: values['skip-interview'] || (values.interview ? false : undefined)
          });
          console.log(
            created.stage === 'request'
              ? `Created task #${created.number}. The interviewer asks follow-up questions first: answer with task answer --number ${created.number} --text "...", or skip with task submit --number ${created.number}.`
              : `Created task #${created.number} (${created.stage}). Next: task accept --number ${created.number}`
          );
          return;
        }
        case 'link':
          console.log(
            await linkTask(pool, {
              ...target,
              number: number(),
              parent: values.parent === undefined ? undefined : taskNumber(values.parent, 'parent'),
              after: (values.after ?? []).map((value) => taskNumber(value, 'after'))
            })
          );
          return;
        case 'hand-in': {
          const handedIn = await handIn(pool, githubClient(), {
            ...target,
            number: number(),
            prTitle: need(values.title, 'title'),
            prBody: values.body,
            verified: values.checked ?? [],
            notVerified: [],
            publicUrl: required('OFFICINA_PUBLIC_URL')
          });
          console.log(
            `Task #${values.number} handed in, now ${handedIn.stage}${handedIn.pullRequest ? `, pull request #${handedIn.pullRequest}` : ''}.`
          );
          return;
        }
        default: {
          const action = taskActionFor(subcommand, values);
          if (!action) throw new TaskCommandError(USAGE);
          const result = await actOnTask(pool, { ...target, number: number(), action });
          const approval =
            result.satisfied === false
              ? ' Approval recorded; more approvals are still needed.'
              : '';
          console.log(
            `Task #${values.number}: ${subcommand} done, now ${result.stage}.${approval}`
          );
          return;
        }
      }
    }

    if (command === 'login-link') {
      console.log(
        await loginLink(pool, {
          publicUrl: required('OFFICINA_PUBLIC_URL'),
          email: values.email,
          repo: values.repo
        })
      );
      return;
    }

    if (command === 'members') {
      console.log(await membersText(pool, { repo: values.repo }));
      return;
    }

    if (command === 'access-log') {
      if (values.before !== undefined && !isAccessEventId(values.before))
        throw new SetupError('--before must be the id of an access event, as the log gives it');
      console.log(await accessLogText(pool, { repo: values.repo, before: values.before }));
      return;
    }

    if (command === 'invite') {
      console.log(
        await invite(pool, {
          publicUrl: required('OFFICINA_PUBLIC_URL'),
          email: need(values.email, 'email'),
          name: need(values.name, 'name'),
          role: need(values.role, 'role'),
          domains: (values.domains ?? '')
            .split(',')
            .map((domain) => domain.trim())
            .filter(Boolean),
          repo: values.repo
        })
      );
      return;
    }

    if (command === 'setup-agents') {
      const port = agentsPort();
      const { changed } = await setupAgents(pool, port, PROMPTS_DIR, await resolveModels(port));
      console.log(
        changed.length ? `agents created or updated: ${changed.join(', ')}` : 'agents up to date'
      );
      return;
    }

    if (isTrialCommand(command)) {
      const agents = agentsPort();
      const deps = { agents, github: githubClient, models: () => resolveModels(agents) };
      const report = await trialCommand(pool, deps, command, values);
      console.log(JSON.stringify(report, null, 2));
      if ('problems' in report && report.problems.length)
        throw new TrialError(report.problems.join('\n'));
      return;
    }

    if (command === 'add-project') {
      const {
        workspace,
        repo,
        'owner-email': email,
        'owner-name': name,
        'config-file': configFile
      } = values;
      if (!workspace || !repo || !email || !name) throw new SetupError(USAGE);
      const result = await addProject(
        pool,
        { github: githubClient(), agents: agentsPort() },
        {
          workspace,
          repo,
          owner: { email, name },
          ...(configFile ? { configYaml: await Bun.file(configFile).text() } : {})
        }
      );
      console.log(JSON.stringify(result, null, 2));
      if (result.onboardingTask !== null) {
        console.log(
          `agent docs missing on the default branch: ${result.missingDocs.join(', ')}. Task ${result.onboardingTask} writes them; no other task is built until it is merged or cancelled.`
        );
      }
      return;
    }

    throw new TaskCommandError(USAGE);
  } finally {
    await pool.end();
  }
};

/** Errors that say what to fix, printed as their message alone. */
const EXPECTED_ERRORS = [SetupError, TaskCommandError, TrialError];

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(EXPECTED_ERRORS.some((type) => error instanceof type) ? error.message : error);
    process.exit(1);
  });
}
