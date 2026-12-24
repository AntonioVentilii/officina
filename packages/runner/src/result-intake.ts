import { parseAgentOutput, type AgentOutput } from '@officina/core';
import { RESULT_TOOL, type RunnerRole } from './definitions';
import type { RunOutcome } from './outcome';
import type { ManagedAgentsPort, SessionEvent } from './port';

export const MAX_RESULT_ATTEMPTS = 3;

/** Project-specific checks beyond the contract, e.g. the pull request title format. */
export type ResultCheck = (
  output: AgentOutput<RunnerRole>
) => readonly string[] | Promise<readonly string[]>;

/**
 * Answers a session's custom tool calls: takes the first valid `submit_result`, returns the
 * problems of an invalid one to the agent, and interrupts the session once its attempts are spent.
 */
export const createResultIntake = (
  port: ManagedAgentsPort,
  sessionId: string,
  input: { readonly role: RunnerRole; readonly validate?: ResultCheck | undefined }
) => {
  let result: AgentOutput<RunnerRole> | null = null;
  let attempts = 0;
  /** Whether the last attempt was rejected too, which ends the session. */
  let spent = false;
  /** The problems of the last submission rejected. */
  let refused: readonly string[] | null = null;

  const answer = (call: SessionEvent, reply: { text: string; isError: boolean }) =>
    port.send(sessionId, [{ type: 'user.custom_tool_result', toolUseId: call.id, ...reply }]);

  const take = async (call: SessionEvent): Promise<void> => {
    if (call.name !== RESULT_TOOL) {
      return answer(call, { text: `Unknown tool. Use ${RESULT_TOOL}.`, isError: true });
    }
    // The accepted result stands: a later submission neither replaces it nor counts against it.
    if (result !== null) {
      return answer(call, { text: 'A result was already accepted. Stop here.', isError: true });
    }
    attempts += 1;
    const parsed = parseAgentOutput(
      input.role,
      (call.input as { result?: unknown } | undefined)?.result
    );
    const problems = parsed.ok ? ((await input.validate?.(parsed.output)) ?? []) : parsed.errors;
    if (parsed.ok && problems.length === 0) {
      result = parsed.output;
      return answer(call, { text: 'Result accepted. Stop here.', isError: false });
    }
    await answer(call, {
      text: `Result rejected:\n${problems.map((error) => `- ${error}`).join('\n')}`,
      isError: true
    });
    refused = problems;
    if (attempts < MAX_RESULT_ATTEMPTS) return;
    await port.send(sessionId, [{ type: 'user.interrupt' }]);
    spent = true;
  };

  /** Why the last submission was rejected, or `null` when none was. */
  const refusal = (): RunOutcome | null => refused && { kind: 'invalid_result', errors: refused };

  /** How the submissions settled the run, or `null` when none of them did. */
  const outcome = (): RunOutcome | null => {
    if (spent) return refusal();
    return result === null ? null : { kind: 'result', output: result };
  };

  return { take, outcome, refusal };
};
