import {
  BUILD_ROLES,
  ENGINE,
  GITHUB_REVIEWABLE,
  branchForTask,
  catalogPagesToRead,
  parseProjectConfig,
  type AgentOutput,
  type Catalog,
  type CatalogPages,
  type ProjectConfig,
  type PushFacts,
  type Task
} from '@officina/core';
import {
  applyCommand,
  expectedHead,
  recordHeadCarried,
  type ApplyResult,
  latestBuild,
  linkPullRequest,
  loadTaskContext,
  stillRunning,
  type StoredTaskContext
} from '@officina/db';
import type { GitHubClient, RepoRef } from '@officina/github';
import type { Pool } from 'pg';
import { cancelTaskAutoMerge, stopAutoMergeOnLeaving } from './auto-merge';
import { eachTaskOnItsOwn, type TaskFailure } from './each-task';
import type { SyncGitHubPort } from './finish-verified';
import {
  sendBackIfRed,
  sendBackRedChecks,
  sendBackUnreadChecks,
  type HeadSource
} from './head-checks';
import {
  implementedStatus,
  recordOwnStatusCommit,
  specPathIn,
  syncSpecStatus
} from './spec-status';
import { taskLink } from './task-link';

export type PullRequestPort = Pick<GitHubClient, 'openPullRequest'> & SyncGitHubPort;

export type PushFactsPort = Pick<GitHubClient, 'pushFacts' | 'readFile'>;

/**
 * What was really pushed to a task branch, read from GitHub, never from whoever pushed it, with the
 * catalog pages as pushed: an edit that does not name a new file does not pass for listing it.
 */
export const readPush = async (
  github: PushFactsPort,
  ref: { readonly installationId: number; readonly repo: string },
  input: { readonly base: string; readonly branch: string; readonly catalogs: readonly Catalog[] }
): Promise<PushFacts & { readonly catalogPages: CatalogPages }> => {
  const facts = await github.pushFacts({ ...ref, base: input.base, branch: input.branch });
  const catalogPages: Record<string, string | null> = {};
  for (const page of catalogPagesToRead(input.catalogs, facts.addedPaths)) {
    // At the head the diff was read from, so a later push cannot change what is checked.
    catalogPages[page] =
      (await github.readFile({ ...ref, path: page, branch: facts.headSha }))?.text ?? null;
  }
  return { ...facts, catalogPages };
};

/** What a build round that pushed tells the pull request. */
export type PushedBuild = Extract<AgentOutput<'builder' | 'onboarder'>, { outcome: 'pushed' }>;

/** A task whose build pushed but whose pull request is not linked yet. */
const awaitsPullRequest = (context: StoredTaskContext | null): context is StoredTaskContext =>
  context !== null &&
  context.pullRequest === null &&
  context.task.headSha !== null &&
  // Every stage after a push expects the task's pull request to be open.
  GITHUB_REVIEWABLE.has(context.task.stage);

/** The pushed result a finished build recorded, if it left one to open the pull request from. */
const recordedPush = (run: { status: string; result: unknown } | null): PushedBuild | null => {
  if (!run || stillRunning(run)) return null;
  const built = run.result as Partial<PushedBuild> | null;
  return built?.outcome === 'pushed' && built.prTitle ? (built as PushedBuild) : null;
};

const bullets = (items: readonly string[]) =>
  items.map((item) => `- ${item}`).join('\n') || '- nothing reported';

/**
 * What the build wrote for the body: in the project's pull request template when it gave one (the
 * template's sections first, Officina's link after a rule), else Officina's own shape. A body is
 * only accepted when the template was read (`bodyProblems`), so one stored stands for it.
 */
const builtSections = (link: string, built: PushedBuild): string[] => {
  const source = `Implements the approved spec of ${link}.`;
  return built.prBody
    ? [built.prBody, `---\n\n${source}`]
    : [
        source,
        `Verified:\n${bullets(built.verified)}`,
        `Not verified:\n${bullets(built.notVerified)}`
      ];
};

const pullRequestBody = (link: string, built: PushedBuild, issue: number | null) =>
  [
    ...builtSections(link, built),
    'followUps' in built
      ? `Follow-ups, smells found while reading the code and left for their own changes:\n${bullets(built.followUps)}`
      : null,
    issue ? `Closes #${issue}` : null
  ]
    .filter(Boolean)
    .join('\n\n');

/**
 * Opens a built task's pull request, marks the spec in progress and links it, last: until the link
 * is stored the task still awaits its pull request, so a failure anywhere is retried by the next
 * catch-up. Safe to run again: `openPullRequest` returns the one already open from the task branch,
 * and the spec status is written once. `null` when the task has one already or does not await one.
 */
export const openTaskPullRequest = async (
  pool: Pool,
  github: PullRequestPort,
  input: { readonly taskId: string; readonly publicUrl: string; readonly built: PushedBuild }
): Promise<{ number: number; url: string } | null> => {
  const context = await loadTaskContext(pool, input.taskId);
  if (!awaitsPullRequest(context) || context.installationId === null) return null;
  const config = parseProjectConfig(context.rawConfig);
  const ref = { installationId: context.installationId, repo: context.repo };
  const branch = branchForTask(context.number);
  const pr = await github.openPullRequest({
    ...ref,
    base: context.defaultBranch,
    branch,
    title: input.built.prTitle,
    body: pullRequestBody(
      taskLink(input.publicUrl, context.projectId, context.number),
      input.built,
      context.issue
    )
  });
  await syncSpecStatus(pool, github, {
    taskId: input.taskId,
    ref,
    branch,
    base: context.defaultBranch,
    specDir: config.ok ? config.config.docs.specDir : null,
    status: `In progress (#${pr.number})`
  });
  await linkPullRequest(pool, input.taskId, pr.number);
  return pr;
};

/**
 * The scheduler's catch-up for a pull request a build failed to open after its round was applied
 * (GitHub down, the process dying). It opens it from the latest build's own title and checks: the
 * result an agent's round recorded, or a developer's hand-in, whichever came last. Each
 * task is tried on its own, so one failing does not hold up the others; the failures are returned
 * for the log and retried on the next pass.
 */
export const openMissingPullRequests = async (
  pool: Pool,
  github: PullRequestPort & Pick<GitHubClient, 'failedChecks' | 'cancelAutoMerge'>,
  taskIds: readonly string[],
  publicUrl: string
): Promise<TaskFailure[]> =>
  eachTaskOnItsOwn(taskIds, async (taskId) => {
    if (!awaitsPullRequest(await loadTaskContext(pool, taskId))) return;
    // A step still running opens its own pull request.
    const built = recordedPush(await latestBuild(pool, taskId, BUILD_ROLES));
    if (!built) return;
    const opened = await openTaskPullRequest(pool, github, { taskId, publicUrl, built });
    if (!opened) return;
    // No build round read the checks of a head that reached review this way (a size a person
    // allowed, a build whose pull request failed to open), and GitHub will not report them again.
    const context = await loadTaskContext(pool, taskId);
    if (!context || context.installationId === null) return;
    const source = {
      taskId,
      ref: { installationId: context.installationId, repo: context.repo },
      branch: branchForTask(context.number)
    };
    const sentBack = await sendBackRedChecks(pool, github, source, context.task);
    if (sentBack)
      await stopAutoMergeOnLeaving(
        pool,
        github,
        { ...source, pullRequest: opened.number },
        sentBack
      );
  });

/** A task whose open pull request holds a head Officina took in, which someone else may move. */
type MovableContext = StoredTaskContext & { pullRequest: number; installationId: number };

const movableFromOutside = (context: StoredTaskContext | null): context is MovableContext =>
  context !== null &&
  context.pullRequest !== null &&
  context.installationId !== null &&
  GITHUB_REVIEWABLE.has(context.task.stage) &&
  !context.task.blocked &&
  !context.task.paused;

/**
 * Takes in a head on a task's pull request that Officina did not push: a review bot's fix, a
 * person's commit, an update from the default branch. Read from the pull request on every pass, so
 * a missed webhook cannot hide one, and run before `finishVerifiedSpecs` in the same pass, so
 * Officina's own status commit is recorded before it is looked for. Skipped while a build run is
 * still going: its push, and the status commit after it, are not recorded yet.
 */
export type AdoptPort = PushFactsPort &
  Pick<
    GitHubClient,
    'pullRequest' | 'failedChecks' | 'cancelAutoMerge' | 'changeOf' | 'commitChanges'
  >;

/**
 * What follows a head taken in: auto-merge off if the task left `merging`, since GitHub would land
 * the new head once its checks pass, and the checks already red on it sent to the builder.
 */
const afterAdoption = async (
  pool: Pool,
  github: AdoptPort,
  input: HeadSource & { readonly pullRequest: number },
  adopted: ApplyResult
) => {
  await stopAutoMergeOnLeaving(pool, github, input, adopted);
  if (adopted.ok) await sendBackRedChecks(pool, github, input, adopted.task);
};

/**
 * The head is the expected one: only checks an earlier pass could not read are left to look at. A
 * pull request merged or closed while the task was held is left to the catch-up, which settles it.
 */
const readMissedChecks = async (
  pool: Pool,
  github: AdoptPort,
  source: HeadSource & { readonly pullRequest: number },
  {
    task,
    expected,
    open
  }: { readonly task: Task; readonly expected: string; readonly open: boolean }
) => {
  if (!task.headSha || !open) return;
  const sentBack = await sendBackUnreadChecks(pool, github, source, {
    taskHead: task.headSha,
    standing: expected
  });
  if (sentBack) await stopAutoMergeOnLeaving(pool, github, source, sentBack);
};

/**
 * Whether a new head carries exactly the change of the one people verified, file by file with the
 * same content: an update from the default branch that touched none of the change's files. When
 * GitHub may have cut either list, nothing can be said and the answer is no.
 */
const sameChange = async (
  github: AdoptPort,
  ref: RepoRef,
  input: { base: string; verified: string; head: string }
): Promise<boolean> => {
  const verified = await github.changeOf({ ...ref, base: input.base, head: input.verified });
  if (verified === null) return false;
  return verified === (await github.changeOf({ ...ref, base: input.base, head: input.head }));
};

/**
 * Keeps the review and the verification for a new head with the same change, recorded as
 * `head_carried` so it stands for the task's head: feedback on it counts for the task, and at
 * merging the approval and the merge are done again for it. At merging, auto-merge pinned to the
 * old commit is turned off first and the carry waits for the next pass when GitHub refuses, so an
 * auto-merge nobody confirmed off never lands the new head. Checks already red on it still send
 * the work back.
 */
const carryHead = async (
  pool: Pool,
  github: AdoptPort,
  input: {
    context: MovableContext;
    ref: RepoRef;
    headSha: string;
    from: string;
    open: boolean;
  }
) => {
  const { context, ref } = input;
  const { task, pullRequest } = context;
  if (!task.headSha) return;
  if (task.stage === 'merging')
    await cancelTaskAutoMerge(pool, github, {
      id: task.id,
      ...ref,
      pullRequest
    });
  const carried = await recordHeadCarried(pool, {
    taskId: task.id,
    stage: task.stage,
    taskHead: task.headSha,
    from: input.from,
    headSha: input.headSha
  });
  // One merged or closed is left to the catch-up, as in `readMissedChecks`.
  if (!carried || !input.open) return;
  const source = { taskId: task.id, ref, branch: branchForTask(context.number) };
  const sentBack = await sendBackIfRed(pool, github, source, {
    sha: input.headSha,
    taskHead: task.headSha
  });
  if (sentBack) await stopAutoMergeOnLeaving(pool, github, { ...source, pullRequest }, sentBack);
};

/**
 * The branch head to take in from outside, or `null` when there is none: the head is the expected
 * one after all, or the Implemented status commit an earlier pass wrote at merging but never
 * recorded (its answer lost, or the process gone right after the write), which is recorded now as
 * the task's head instead, so the verified task is not sent back for Officina's own commit.
 */
const outsideHead = async (
  pool: Pool,
  github: AdoptPort,
  input: { context: MovableContext; ref: RepoRef; expected: string; config: ProjectConfig }
): Promise<(PushFacts & { readonly catalogPages: CatalogPages }) | null> => {
  const { context, config } = input;
  const head = await readPush(github, input.ref, {
    base: context.defaultBranch,
    branch: branchForTask(context.number),
    catalogs: config.docs.standards.catalogs
  });
  if (head.headSha === input.expected) return null;
  const path = specPathIn(head.changedPaths, config.docs.specDir);
  if (context.task.stage !== 'merging' || !path) return head;
  const own = await recordOwnStatusCommit(pool, github, {
    taskId: context.task.id,
    ref: input.ref,
    status: implementedStatus(context.pullRequest),
    head: head.headSha,
    expected: input.expected,
    path,
    at: { stage: context.task.stage, headSha: context.task.headSha }
  });
  return own ? null : head;
};

const adoptOutsidePush = async (pool: Pool, github: AdoptPort, taskId: string) => {
  const context = await loadTaskContext(pool, taskId);
  if (!movableFromOutside(context)) return;
  const { task } = context;
  const build = await latestBuild(pool, taskId, BUILD_ROLES);
  if (build && stillRunning(build)) return;
  const ref = { installationId: context.installationId, repo: context.repo };
  const expected = await expectedHead(pool, taskId);
  if (!expected) return;
  const { pullRequest } = context;
  const onGitHub = await github.pullRequest({ ...ref, pullRequest });
  const prHead = onGitHub.head.sha;
  const open = onGitHub.state === 'open';
  const source = { taskId, ref, branch: branchForTask(context.number), pullRequest };
  if (prHead === expected) return readMissedChecks(pool, github, source, { task, expected, open });
  const base = context.defaultBranch;
  if (await sameChange(github, ref, { base, verified: expected, head: prHead })) {
    await carryHead(pool, github, { context, ref, headSha: prHead, from: expected, open });
    return;
  }
  const config = parseProjectConfig(context.rawConfig);
  if (!config.ok) return;
  const head = await outsideHead(pool, github, { context, ref, expected, config: config.config });
  if (!head) return;
  const adopted = await applyCommand(pool, {
    taskId,
    command: { type: 'outside_push', ...head },
    actor: ENGINE,
    guard: (current) => current.stage === task.stage && current.headSha === task.headSha
  });
  await afterAdoption(pool, github, source, adopted);
};

/** Each task on its own; the failures are returned for the log and tried again on the next pass. */
export const adoptOutsidePushes = async (
  pool: Pool,
  github: AdoptPort,
  taskIds: readonly string[]
): Promise<TaskFailure[]> =>
  eachTaskOnItsOwn(taskIds, (taskId) => adoptOutsidePush(pool, github, taskId));
