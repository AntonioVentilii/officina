import type { ToolContext } from './tool';
import { callTool, toolDefinitions } from './tools';

/**
 * The MCP protocol over Streamable HTTP, stateless: every POST carries one JSON-RPC message and is
 * answered with plain JSON, so no session id is minted and nothing streams. Claude's connectors
 * follow the 2025 revisions of the spec, which start with `initialize`.
 */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

const INSTRUCTIONS = `Officina is the workshop where a team asks for changes to its products in plain language. Agents interview, plan, build and review; people approve the plan, check the result and merge.

How to help the person:
- To ask for something (change a text, report a bug, add a feature), gather what, where, why and what must not change, one question at a time, then call open_request.
- To see what needs them, call whats_waiting_on_me, then show_task for each item.
- An agent's question: relay it in plain words and pass the answer with answer_question.
- A question meant for someone else, such as a product decision: an owner hands it to that member with hand_question.
- A task that must wait (for example for another task to be merged): pause it with pause_task, never by answering its question with "wait"; resume_task starts it again. Both need the right to steer the work.
- A plan to approve or a result to check: show the plan or the checklist from show_task. Record each item checked, by the person or by you for them, with check_item and how it was checked; call review only after the person confirms. An approval from chat is a proposal the person confirms on the board.
- A developer who builds a task themselves: read it with show_task, call claim_build only when they ask to build it, build the approved plan on the task branch, push it and call hand_in_build; hand_back_build gives the build back if they stop.
Always give the person the task link. Never invent their answers or decisions.`;

type JsonRpcId = string | number;

interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: JsonRpcId | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

const ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602
} as const;

export type McpReply =
  { readonly status: 202 } | { readonly status: 200 | 400; readonly body: Record<string, unknown> };

const failure = (
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: Record<string, unknown>
): McpReply => ({
  status: code === ERRORS.parse || code === ERRORS.invalidRequest ? 400 : 200,
  body: { jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } }
});

const success = (id: JsonRpcId, result: Record<string, unknown>): McpReply => ({
  status: 200,
  body: { jsonrpc: '2.0', id, result }
});

const isInitialize = (message: unknown): boolean =>
  Boolean(message) &&
  typeof message === 'object' &&
  (message as { method?: unknown }).method === 'initialize';

/**
 * The message a request carries, or the refusal of one that is not JSON or asks for a protocol
 * revision Officina does not speak. `initialize` is where the revision is agreed, so it may ask.
 */
export const readMessage = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly message: unknown }
  | { readonly ok: false; readonly reply: McpReply }
> => {
  let message: unknown;
  try {
    message = JSON.parse(await request.text());
  } catch {
    return { ok: false, reply: failure(null, ERRORS.parse, 'invalid JSON') };
  }
  const asked = request.headers.get('mcp-protocol-version');
  if (!asked || isInitialize(message) || PROTOCOL_VERSIONS.some((version) => version === asked))
    return { ok: true, message };
  return {
    ok: false,
    reply: failure(null, ERRORS.invalidRequest, `unsupported protocol version ${asked}`, {
      supported: PROTOCOL_VERSIONS
    })
  };
};

/** A request that waits for an answer, by its id and method. */
interface Call {
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params: Record<string, unknown> | undefined;
}

/** The call a message makes, or the reply to one that makes none. */
const callOf = (message: unknown): { readonly call: Call } | { readonly reply: McpReply } => {
  if (Array.isArray(message))
    return {
      reply: failure(null, ERRORS.invalidRequest, 'send one JSON-RPC message per request')
    };
  const request = message as JsonRpcRequest | null;
  if (!request || typeof request !== 'object' || request.jsonrpc !== '2.0')
    return { reply: failure(null, ERRORS.invalidRequest, 'not a JSON-RPC 2.0 message') };
  const { id, method, params } = request;
  // Notifications and responses need no answer.
  if (id === undefined || id === null || typeof method !== 'string')
    return { reply: { status: 202 } };
  return { call: { id, method, params } };
};

const initialized = ({ id, params }: Call, serverVersion: string): McpReply =>
  success(id, {
    protocolVersion:
      PROTOCOL_VERSIONS.find((version) => version === params?.protocolVersion) ??
      PROTOCOL_VERSIONS[0],
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: 'officina', title: 'Officina', version: serverVersion },
    instructions: INSTRUCTIONS
  });

const toolCalled = async (
  { id, params }: Call,
  context: () => Promise<ToolContext>
): Promise<McpReply> => {
  const name = params?.name;
  if (typeof name !== 'string') return failure(id, ERRORS.invalidParams, 'name is required');
  const outcome = await callTool(await context(), name, params?.arguments);
  if (!outcome) return failure(id, ERRORS.invalidParams, `unknown tool ${name}`);
  return success(id, {
    content: [{ type: 'text', text: outcome.text }],
    isError: outcome.isError
  });
};

/** Answers one JSON-RPC message from an authenticated member. */
export const handleMcp = async (
  message: unknown,
  context: () => Promise<ToolContext>,
  serverVersion: string
): Promise<McpReply> => {
  const read = callOf(message);
  if ('reply' in read) return read.reply;
  const { call } = read;
  switch (call.method) {
    case 'initialize':
      return initialized(call, serverVersion);
    case 'ping':
      return success(call.id, {});
    case 'tools/list':
      return success(call.id, { tools: toolDefinitions() });
    case 'tools/call':
      return toolCalled(call, context);
    default:
      return failure(call.id, ERRORS.methodNotFound, `method ${call.method} is not supported`);
  }
};
