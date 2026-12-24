import { TrialError } from '@officina/engine';
import { PROMPTS_DIR } from '@officina/runner';
import { agentsPort, githubClient, required } from './cli-clients';
import { checked, need } from './cli-flags';
import { taskCommand, type CommandInput } from './cli-tasks';
import { USAGE } from './cli-usage';
import { accessLogText, invite, loginLink, memberNameSchema, membersText } from './people';
import { SetupError, addProject, resolveModels, setupAgents } from './setup';
import { TaskCommandError } from './task-errors';
import { isTrialCommand, trialCommand } from './trial';

/** Prints a sign-in link, for someone who can reach the server but not the board. */
const printLoginLink = async ({ pool, flags }: CommandInput) =>
  console.log(
    await loginLink(pool, {
      publicUrl: required('OFFICINA_PUBLIC_URL'),
      email: flags.email,
      repo: flags.repo
    })
  );

const printMembers = async ({ pool, flags }: CommandInput) =>
  console.log(await membersText(pool, { repo: flags.repo }));

const printAccessLog = async ({ pool, flags }: CommandInput) =>
  console.log(await accessLogText(pool, { repo: flags.repo }));

const inviteMember = async ({ pool, flags }: CommandInput) =>
  console.log(
    await invite(pool, {
      email: need(flags.email, 'email'),
      ...checked(memberNameSchema, { name: need(flags.name, 'name') }, { name: 'name' }),
      role: need(flags.role, 'role'),
      domains: (flags.domains ?? '')
        .split(',')
        .map((domain) => domain.trim())
        .filter(Boolean),
      repo: flags.repo,
      publicUrl: required('OFFICINA_PUBLIC_URL')
    })
  );

const syncRoleAgents = async ({ pool }: CommandInput) => {
  const port = agentsPort();
  const { changed } = await setupAgents(pool, port, PROMPTS_DIR, await resolveModels(port));
  console.log(
    changed.length ? `agents created or updated: ${changed.join(', ')}` : 'agents up to date'
  );
};

const registerProject = async ({ pool, flags }: CommandInput) => {
  const {
    workspace,
    repo,
    'owner-email': email,
    'owner-name': name,
    'config-file': configFile
  } = flags;
  if (!workspace || !repo || !email || !name) throw new SetupError(USAGE);
  const owner = { email, ...checked(memberNameSchema, { name }, { name: 'owner-name' }) };
  const result = await addProject(
    pool,
    { github: githubClient(), agents: agentsPort() },
    {
      workspace,
      repo,
      owner,
      ...(configFile ? { configYaml: await Bun.file(configFile).text() } : {})
    }
  );
  console.log(JSON.stringify(result, null, 2));
  if (result.onboardingTask !== null)
    console.log(
      `agent docs missing on the default branch: ${result.missingDocs.join(', ')}. Task ${result.onboardingTask} writes them; no other task is built until it is merged or cancelled.`
    );
};

const runTrial = async (
  { pool, flags }: CommandInput,
  command: Parameters<typeof trialCommand>[2]
) => {
  const agents = agentsPort();
  const deps = { agents, github: githubClient, models: () => resolveModels(agents) };
  const report = await trialCommand(pool, deps, command, flags);
  console.log(JSON.stringify(report, null, 2));
  if ('problems' in report && report.problems.length)
    throw new TrialError(report.problems.join('\n'));
};

const COMMANDS: ReadonlyMap<string | undefined, (input: CommandInput) => Promise<void>> = new Map([
  ['login-link', printLoginLink],
  ['members', printMembers],
  ['access-log', printAccessLog],
  ['invite', inviteMember],
  ['setup-agents', syncRoleAgents],
  ['add-project', registerProject]
]);

/** Runs the command the first words of the command line name; any other prints the usage. */
export const runCommand = async (
  input: CommandInput,
  [command, subcommand]: readonly string[]
): Promise<void> => {
  if (command === 'task') return taskCommand(input, subcommand);
  if (isTrialCommand(command)) return runTrial(input, command);
  const run = COMMANDS.get(command);
  if (!run) throw new TaskCommandError(USAGE);
  return run(input);
};
