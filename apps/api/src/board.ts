import {
  GUARD_LABELS,
  MODEL_TIERS,
  MODEL_TIER_LABELS,
  REVIEWER_ROLES,
  branchForTask,
  mergedEarlyText,
  openProposals,
  readsTask,
  type ModelTier
} from '@officina/core';
import {
  latestChooserResult,
  listApprovedSubjects,
  listBoardTasks,
  listProposalHistory,
  listSpecVersions,
  listTaskComments,
  listTaskEvents,
  listTaskRuns,
  loadBoardTask,
  loadTaskContext,
  type BoardTaskRow
} from '@officina/db';
import type { Pool } from 'pg';
import { actorLabel, appView, viaView } from './actor-view';
import { allowanceView } from './allowance';
import { approvalState, approvalView, planView } from './approval-view';
import { readyWait } from './build-wait';
import { checklistView, type ChosenChecklist } from './checklist-view';
import { CONFIDENTIAL, confidentialView, type ConfidentialView } from './confidential';
import { eventView } from './event-view';
import { roleLabel } from './labels';
import { learningPullRequestsFor } from './learnings-view';
import { peopleView } from './people-view';
import { projectFacts, type ProjectFacts } from './project-facts';
import { blockedView, handoffNeeds, questionFor } from './question-view';
import { runView } from './runs-view';
import { actionsFor, type BoardAction } from './task-actions';
import { seesTechnical, viewerMember, type BoardViewer } from './viewer';
import { waitingOn, type TaskFacts } from './waiting-on';

/** A model tier with its name, as the board shows and offers it. */
const tierView = (tier: ModelTier) => ({ tier, label: MODEL_TIER_LABELS[tier] });

/** The tier forced on a task, for viewers who see the runs it decides: the model is technical. */
const forcedModelView = (row: Pick<BoardTaskRow, 'forcedModel'>, viewer: BoardViewer) =>
  seesTechnical(viewer) && row.forcedModel ? tierView(row.forcedModel) : null;

/**
 * The hand-in under way on a task's build, while its claim is live: who is handing it in, whether it
 * is the viewer, and since when. Every board that shows the task shows it at work, so nobody hands
 * the build in twice.
 */
const handingInView = (
  row: BoardTaskRow,
  viewer: BoardViewer,
  names: ReadonlyMap<string, string>
) =>
  row.handingInSince
    ? {
        by: row.handingInBy ? (names.get(row.handingInBy) ?? 'a former member') : null,
        you: row.handingInBy === viewer.memberId,
        since: row.handingInSince
      }
    : null;

const cardView = (
  row: BoardTaskRow,
  viewer: BoardViewer,
  task: TaskFacts,
  facts: ProjectFacts
) => ({
  number: row.number,
  title: row.title,
  stage: row.stage,
  lane: row.lane,
  blocked: row.blocked
    ? {
        question: readsTask(viewer, row)
          ? questionFor(viewerMember(viewer), row.blocked)
          : CONFIDENTIAL,
        needs: handoffNeeds(row.blocked)
      }
    : null,
  guards: row.guards.map((guard) => GUARD_LABELS[guard]),
  paused: row.paused,
  userVisible: row.userVisible,
  requester: row.requesterName,
  // Its pull request shows the confidential change itself.
  pullRequest: readsTask(viewer, row) ? row.pullRequest : null,
  costCents: seesTechnical(viewer) ? row.costCents : null,
  forcedModel: forcedModelView(row, viewer),
  running: row.runningRoles.map((role) => ({ role, label: roleLabel(role) })),
  fixRounds: row.fixRounds,
  specVersion: row.specVersion,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  stageSince: row.stageSince,
  autoVerified: row.autoVerified,
  autoMergeOn: row.autoMergeOn,
  learningPullRequests: learningPullRequestsFor(row, viewer),
  handingIn: handingInView(row, viewer, facts.names),
  waitingOn: waitingOn(row, viewer, task, facts)
});

export type CardView = ReturnType<typeof cardView>;

export const boardView = async (pool: Pool, viewer: BoardViewer) => {
  const facts = await projectFacts(pool, viewer);
  const rows = await listBoardTasks(pool, viewer.projectId);
  return Promise.all(
    rows.map(async (row) =>
      cardView(
        row,
        viewer,
        { approval: await approvalState(pool, row, facts), wait: await readyWait(pool, row) },
        facts
      )
    )
  );
};

/**
 * The task's pull request merged on GitHub before people verified it: who merged it, when, and the
 * stage the task was at, said to everyone; the pull request itself only to who reads the task.
 */
const mergedEarlyView = (row: BoardTaskRow, viewer: BoardViewer) => {
  const merged = row.mergedEarly;
  if (!merged) return null;
  const shown = confidentialView(row, viewer);
  return {
    by: merged.by,
    at: merged.at,
    stage: merged.stage,
    pullRequest: shown.value(merged.pullRequest),
    text: shown.text(mergedEarlyText(merged))
  };
};

/** What people wrote on the task: the request that opened it, then the conversation after it. */
const conversationView = (
  comments: Awaited<ReturnType<typeof listTaskComments>>,
  shown: ConfidentialView,
  names: ReadonlyMap<string, string>
) => {
  const [request, ...thread] = comments;
  return {
    request: request
      ? {
          author: actorLabel(request.author, names),
          via: viaView(request.author),
          body: shown.text(request.body, request.author),
          at: request.createdAt
        }
      : null,
    comments: thread.map((comment) => ({
      id: comment.id,
      author: actorLabel(comment.author, names),
      authorKind: comment.author.kind,
      via: viaView(comment.author),
      body: shown.text(comment.body, comment.author),
      at: comment.createdAt
    }))
  };
};

/** Where the task's pull request is, once the task has one. */
const pullRequestUrl = (repo: string | undefined, pullRequest: number | null): string | null =>
  repo && pullRequest ? `https://github.com/${repo}/pull/${pullRequest}` : null;

/**
 * The viewer's own approval that Claude proposed, while they can confirm or discard it: a task on
 * hold takes neither, and the proposal shows again once the hold ends.
 */
const proposalView = (
  row: BoardTaskRow,
  viewer: BoardViewer,
  actions: readonly BoardAction[],
  history: {
    readonly proposals: Parameters<typeof openProposals>[1];
    readonly approvals: Parameters<typeof openProposals>[2];
  }
) => {
  const proposal =
    actions.includes('approve') &&
    openProposals(row, history.proposals, history.approvals).find(
      (open) => open.memberId === viewer.memberId
    );
  return proposal ? { gate: proposal.gate, via: appView(proposal.via) } : null;
};

export const taskView = async (
  pool: Pool,
  viewer: BoardViewer,
  number: number,
  consoleWorkspace?: string
) => {
  const row = await loadBoardTask(pool, viewer.projectId, number);
  if (!row) return null;
  const facts = await projectFacts(pool, viewer);
  const [approval, context, specs, comments, events, runs, chooser, approvals, proposals, wait] =
    await Promise.all([
      approvalState(pool, row, facts),
      loadTaskContext(pool, row.id),
      listSpecVersions(pool, row.id),
      listTaskComments(pool, row.id),
      listTaskEvents(pool, row.id),
      listTaskRuns(pool, row.id),
      latestChooserResult(pool, row.id),
      listApprovedSubjects(pool, row.id),
      listProposalHistory(pool, row.id),
      readyWait(pool, row)
    ]);
  const actions = actionsFor(row, viewer, facts, wait);
  const technical = seesTechnical(viewer);
  const shown = confidentialView(row, viewer);
  return {
    ...cardView(row, viewer, { approval, wait }, facts),
    blocked: row.blocked && blockedView(row, row.blocked, viewer, facts),
    repo: context?.repo ?? null,
    branch: branchForTask(row.number),
    pullRequestUrl: shown.value(pullRequestUrl(context?.repo, row.pullRequest)),
    headSha: shown.value(row.headSha),
    mergedEarly: mergedEarlyView(row, viewer),
    allowance: allowanceView(row, events, facts.names),
    ...conversationView(comments, shown, facts.names),
    specs: specs.map((spec) => ({
      version: spec.version,
      split: spec.split !== null,
      body: shown.text(spec.body),
      author: actorLabel(spec.createdBy, facts.names),
      at: spec.createdAt
    })),
    events: events.map((event) => eventView(event, viewer, shown, facts.names)),
    runs: technical ? runs.map((run) => runView(run, consoleWorkspace)) : [],
    // The tiers a maintainer may force, from the cheapest; the rule picks when none is.
    modelTiers: technical ? MODEL_TIERS.map(tierView) : [],
    plan: shown.value(planView(row, facts)),
    people: peopleView(row, viewer, facts, { approvals, events }),
    approval: approval && approvalView(approval),
    checklist: shown.value(
      await checklistView(pool, {
        taskId: row.id,
        task: row,
        viewer: viewerMember(viewer),
        chosen: chooser as ChosenChecklist | null
      })
    ),
    reviewers: REVIEWER_ROLES.map((role) => ({ role, label: roleLabel(role) })),
    actions,
    proposal: proposalView(row, viewer, actions, { proposals, approvals })
  };
};

export type TaskView = NonNullable<Awaited<ReturnType<typeof taskView>>>;
