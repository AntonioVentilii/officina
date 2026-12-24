import { NO_USAGE, type RunUsage } from '@officina/core';
import type { RunnerRole } from './definitions';
import { untilDeadline, untilStopped } from './event-stream';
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
  /** Called before the brief is sent; `false` ends the run there, its session never put to work. */
  readonly onSessionCreated?: (sessionId: string) => Promise<boolean>;
  readonly validate?: ResultCheck | undefined;
  readonly onEvent?: (event: SessionEvent) => Promise<void> | void;
  /** Hears what the session used however the run ends, since one that throws returns no report. */
  readonly onUsage?: (usage: RunUsage) => void;
  readonly deadlineMs?: number;
}

/** Best-effort: the run ends the same whether the session took it or not. */
const interrupt = (port: ManagedAgentsPort, sessionId: string): Promise<void> =>
  port.send(sessionId, [{ type: 'user.interrupt' }]).catch(() => {});

/** Sends the brief, takes in the session's events until it stops, and says how the run ended. */
const converse = async (
  port: ManagedAgentsPort,
  sessionId: string,
  input: RunInput
): Promise<RunOutcome> => {
  const stream = await port.openStream(sessionId);
  await port.send(sessionId, [{ type: 'user.message', text: input.brief }]);

  const intake = createResultIntake(port, sessionId, input);
  const bounded = untilDeadline(
    untilStopped(port, sessionId, stream),
    input.deadlineMs ?? SESSION_DEADLINE_MS
  );
  const stopped = await listen(bounded.events, intake, input.onEvent);
  // Past the deadline, or with a stream that kept closing: nobody listens any more, so the
  // session must not go on spending, nor pushing with a token about to be revoked.
  if (!stopped) await interrupt(port, sessionId);
  return intake.outcome() ?? stopped ?? (bounded.passed() ? PAST_DEADLINE : NO_RESULT);
};

/**
 * Runs one agent role in one session: opens the event stream before sending the brief so no early
 * event is missed, validates every `submit_result` call against the role's contract, returns the
 * problems to the agent when a result is invalid, and stops only when the session is truly done, or
 * when it runs past its deadline (`SESSION_DEADLINE_MS` unless `deadlineMs` says otherwise), which
 * interrupts it and fails the run unless a result was already accepted. A run that fails because
 * the session gave up carries the last error the session reported, so its cause is not lost. When
 * anything throws once the session exists, the session is interrupted before the error goes on.
 */
export const executeRun = async (port: ManagedAgentsPort, input: RunInput): Promise<RunReport> => {
  const { id: sessionId } = await port.createSession(input.session);
  const readUsage = async () => {
    const usage = await port.sessionUsage(sessionId).catch(() => NO_USAGE);
    input.onUsage?.(usage);
    return usage;
  };
  try {
    const goesOn = (await input.onSessionCreated?.(sessionId)) ?? true;
    const outcome = goesOn ? await converse(port, sessionId, input) : NO_RESULT;
    return { sessionId, usage: await readUsage(), outcome };
  } catch (error) {
    await interrupt(port, sessionId);
    await readUsage();
    throw error;
  }
};
