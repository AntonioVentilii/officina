import type { LogEntry } from '#lib/types.ts';

/** One row of a run's log as it is drawn. */
export type Block =
  | { kind: 'brief' | 'message' | 'feedback' | 'error'; id: string; text: string }
  | { kind: 'thinking'; id: string; count: number }
  | {
      kind: 'tool';
      id: string;
      callId: string;
      name: string;
      summary: string;
      result: { text: string; isError: boolean } | null;
    }
  | { kind: 'submitted'; id: string; outcome: string }
  | { kind: 'officina'; id: string; type: string; payload: unknown };

/** The block an entry opens; null for one that opens none, such as a status or a tool's result. */
const blockOf = (entry: LogEntry): Block | null => {
  switch (entry.kind) {
    case 'thinking':
      return { kind: 'thinking', id: entry.id, count: 1 };
    case 'tool':
      return {
        kind: 'tool',
        id: entry.id,
        callId: entry.callId,
        name: entry.name,
        summary: entry.summary,
        result: null
      };
    case 'message':
    case 'brief':
    case 'feedback':
    case 'error':
      return { kind: entry.kind, id: entry.id, text: entry.text };
    case 'submitted':
      return { kind: 'submitted', id: entry.id, outcome: entry.outcome };
    case 'officina':
      return { kind: 'officina', id: entry.id, type: entry.type, payload: entry.payload };
    default:
      return null;
  }
};

/** Gives a tool's result to the call it answers. */
const absorbResult = (blocks: Block[], entry: Extract<LogEntry, { kind: 'tool_result' }>) => {
  const call = blocks.findLast((block) => block.kind === 'tool' && block.callId === entry.callId);
  if (call?.kind === 'tool') call.result = { text: entry.text, isError: entry.isError };
};

/** Tool calls absorb their result, and runs of thinking collapse into one row. */
export const foldLog = (entries: readonly LogEntry[]): Block[] => {
  const blocks: Block[] = [];
  for (const entry of entries) {
    if (entry.kind === 'tool_result') {
      absorbResult(blocks, entry);
      continue;
    }
    const last = blocks.at(-1);
    if (entry.kind === 'thinking' && last?.kind === 'thinking') {
      last.count++;
      continue;
    }
    const block = blockOf(entry);
    if (block) blocks.push(block);
  }
  return blocks;
};
