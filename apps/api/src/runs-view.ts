import { NO_TOKENS, addTokens, type AgentRole } from '@officina/core';
import { listProjectRuns, stillRunning, type RunRow } from '@officina/db';
import type { Pool } from 'pg';
import { roleLabel } from './labels';
import type { BoardViewer } from './viewer';

/** The roles the Agents page lists, in its order, with what each one does. */
const AGENTS_PAGE: readonly { readonly role: AgentRole; readonly does: string }[] = [
  { role: 'spec', does: 'Reads the repo and writes a spec in its template' },
  { role: 'builder', does: 'Implements the approved spec on the task branch' },
  { role: 'reviewer_spec', does: 'Checks the diff does what the spec says, no more' },
  { role: 'reviewer_correctness', does: 'Checks correctness and project conventions' },
  { role: 'chooser', does: 'Decides who approves and how closely; can only raise the bar' },
  { role: 'onboarder', does: "Writes a new project's agent docs before anything else is built" }
];

const costOf = (runs: readonly RunView[]) =>
  runs.reduce((sum, run) => sum + (run.costCents ?? 0), 0);

const tokensOf = (runs: readonly RunView[]) =>
  runs.reduce((sum, run) => addTokens(sum, run.tokens), NO_TOKENS);

/** The share of a role's finished runs that succeeded, in percent; none before one finishes. */
const successRate = (runs: readonly RunView[]) => {
  const finished = runs.filter((run) => run.status === 'succeeded' || run.status === 'failed');
  const succeeded = finished.filter((run) => run.status === 'succeeded').length;
  return finished.length ? Math.round((succeeded / finished.length) * 100) : null;
};

/**
 * The Agents page: each role it lists with its numbers over the runs the page shows (their cost
 * and tokens, so roles, models and efforts can be compared), and their cost in all.
 */
export const agentsView = (runs: readonly RunView[]) => ({
  agents: AGENTS_PAGE.map(({ role, does }) => {
    const own = runs.filter((run) => run.role === role);
    return {
      role,
      label: roleLabel(role),
      does,
      running: own.some(stillRunning),
      runs: own.length,
      success: successRate(own),
      costCents: costOf(own),
      tokens: tokensOf(own)
    };
  }),
  costCents: costOf(runs)
});

export const consoleUrl = (workspace: string | undefined, sessionId: string | null) =>
  workspace && sessionId
    ? `https://platform.claude.com/workspaces/${workspace}/sessions/${sessionId}`
    : null;

type RunView = ReturnType<typeof runView>;

export const runView = (run: RunRow, consoleWorkspace: string | undefined) => ({
  id: run.id,
  taskNumber: run.taskNumber,
  taskTitle: run.taskTitle,
  role: run.role,
  label: roleLabel(run.role),
  agentVersion: run.agentVersion,
  stage: run.stage,
  status: run.status,
  model: run.model,
  costCents: run.costCents,
  tokens: run.tokens,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  eventCount: run.eventCount,
  consoleUrl: consoleUrl(consoleWorkspace, run.sessionId),
  result: run.result
});

/** How many of a project's latest runs its Agents page lists. */
const PROJECT_RUNS = 60;

export const runsView = async (pool: Pool, viewer: BoardViewer, consoleWorkspace?: string) =>
  (await listProjectRuns(pool, viewer.projectId, PROJECT_RUNS)).map((run) =>
    runView(run, consoleWorkspace)
  );
