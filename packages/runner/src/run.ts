import { NO_USAGE, type RunUsage } from '@officina/core';
import type { RunnerRole } from './definitions';
import { sessionEvents, untilDeadline } from './event-stream';
import { interruptSession } from './interrupt';
import type { RunOutcome, SessionError } from './outcome';
import type { ManagedAgentsPort, SessionEvent, SessionRequest } from './port';
import { createResultIntake, type ResultCheck } from './result-intake';
import { NO_RESULT, sessionErrorOf, stopOutcome, stops } from './session-stop';

/**
 * How long one session may run before its step stops waiting: past it the session is interrupted
 * and the run fails, so a stream that stops sending events cannot hold the role forever.
 */
export const SESSION_DEADLINE_MS = 2 * 60 * 60 * 1000;

const PAST_DEADLINE: RunOutcome = {
  kind: 'failed',
  reason: 'the session ran past its deadline and was interrupted'
};

/** The runner every run records: Managed Agents is the only one. */
export const RUNNER = 'managed_agents';

export interface RunReport {
  readonly sessionId: string;
  readonly outcome: RunOutcome;
  readonly usage: RunUsage;
}

/**
 * Takes in the session's events until it stops, and says how a session that left no result ended, or
 * `null` when the events ended before it stopped.
 */
const listen = async (
  events: AsyncIterable<SessionEvent>,
  intake: ReturnType<typeof createResultIntake>,
  onEvent: ((event: SessionEvent) => Promise<void> | void) | undefined
): Promise<RunOutcome | null> => {
  let sessionError: SessionError | null = null;
  for await (const event of events) {
    await onEvent?.(event);
    if (event.type === 'agent.custom_tool_use') await intake.take(event);
    if (event.type === 'session.error') sessionError = sessionErrorOf(event);
    if (stops(event)) return stopOutcome(event, sessionError);
  }
  return null;
};

interface RunInput {
  readonly role: RunnerRole;
  readonly session: SessionRequest;
  readonly brief: string;
  readonly onSessionCreated?: (sessionId: string) => Promise<void> | void;
  readonly validate?: ResultCheck | undefined;
  readonly onEvent?: (event: SessionEvent) => Promise<void> | void;
  /** Hears what the session used however the run ends, since one that throws returns no report. */
  readonly onUsage?: (usage: RunUsage) => void;
  readonly deadlineMs?: number;
}

/** Sends the brief, takes in the session's events until it stops, and says how the run ended. */
const converse = async (
  port: ManagedAgentsPort,
  sessionId: string,
  input: RunInput
): Promise<RunOutcome> => {
  const stream = await port.openStream(sessionId);
  try {
    await port.send(sessionId, [{ type: 'user.message', text: input.brief }]);
  } catch (error) {
    // Nobody reads the stream then, so nobody else would close it.
    await stream[Symbol.asyncIterator]().return?.();
    throw error;
  }

  const intake = createResultIntake(port, sessionId, input);
  const bounded = untilDeadline(
    sessionEvents(port, sessionId, stream),
    input.deadlineMs ?? SESSION_DEADLINE_MS
  );
  const stopped = await listen(bounded.events, intake, input.onEvent).catch((error: unknown) => {
    // What the session submitted has settled the run already: losing touch with it changes nothing.
    if (intake.outcome()) return null;
    throw error;
  });
  // Past the deadline, or with a stream that kept closing or failing: nobody listens any more, so the
  // session must not go on spending, nor pushing with a token about to be revoked.
  if (!stopped) await interruptSession(port, sessionId);
  return intake.outcome() ?? stopped ?? (bounded.passed() ? PAST_DEADLINE : NO_RESULT);
};

/**
 * Runs one agent role in one session: opens the event stream before sending the brief so no early
 * event is missed, validates every `submit_result` call against the role's contract, returns the
 * problems to the agent when a result is invalid, and stops only when the session is truly done, or
 * when it runs past its deadline (`SESSION_DEADLINE_MS` unless `deadlineMs` says otherwise), which
 * interrupts it and fails the run unless a result was already accepted. A run that fails because
 * the session gave up carries the last error the session reported, so its cause is not lost. When
 * anything throws before a result settled the run, the session is interrupted and the error goes on.
 */
export const executeRun = async (port: ManagedAgentsPort, input: RunInput): Promise<RunReport> => {
  const { id: sessionId } = await port.createSession(input.session);
  const readUsage = async () => {
    const usage = await port.sessionUsage(sessionId).catch(() => NO_USAGE);
    input.onUsage?.(usage);
    return usage;
  };
  try {
    await input.onSessionCreated?.(sessionId);
    const outcome = await converse(port, sessionId, input);
    return { sessionId, usage: await readUsage(), outcome };
  } catch (error) {
    await interruptSession(port, sessionId);
    await readUsage();
    throw error;
  }
};
