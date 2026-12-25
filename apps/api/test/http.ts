import type { boardView, TaskView } from '../src/board';
import type { learningsView } from '../src/learnings-view';
import type { notificationsView } from '../src/notifications';
import type { accessLogView, membersView } from '../src/people';
import type { runLog } from '../src/run-log';
import type { agentsView, runsView } from '../src/runs-view';

/** A value as JSON carries it: the same shape, with each date as text. */
type Jsonified<T> = T extends Date
  ? string
  : T extends readonly (infer Item)[]
    ? Jsonified<Item>[]
    : T extends object
      ? { [Key in keyof T]: Jsonified<T[Key]> }
      : T;

type Answered<View extends (...args: never[]) => unknown> = Jsonified<Awaited<ReturnType<View>>>;

export type TaskAnswer = Jsonified<TaskView>;
export type BoardAnswer = { tasks: Answered<typeof boardView>; roleLabels: Record<string, string> };
export type LearningsAnswer = { learnings: Answered<typeof learningsView> };
export type MembersAnswer = { members: Answered<typeof membersView> };
export type AccessLogAnswer = { events: Answered<typeof accessLogView>; keptFor: string };
export type NotificationsAnswer = { notifications: Answered<typeof notificationsView> };
export type RunsAnswer = { runs: Answered<typeof runsView> } & Answered<typeof agentsView>;
export type RunLogAnswer = Answered<typeof runLog>;
/** The fields of `/api/me` the tests read. */
export type MeAnswer = {
  projects: { can: string[]; interviews: boolean | null }[];
  limits: Record<string, unknown>;
  connectorUrl: string;
  member: { id: string; name: string };
};
export type ErrorAnswer = { error: string };

/** What an answer holds, read as the type its route returns. */
export const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

/** A value the test goes on with; the test fails here when an answer does not hold it. */
export const present = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error('the answer does not hold it');
  return value;
};
