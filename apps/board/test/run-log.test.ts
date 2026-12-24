/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { foldLog } from '../src/lib/run-log';
import type { LogEntry } from '../src/lib/types';

const at = '2026-11-20T12:00:00Z';
const thinking = (id: string): LogEntry => ({ id, at, kind: 'thinking' });
const tool = (id: string): LogEntry => ({ id, at, kind: 'tool', name: 'bash', summary: id });
const result = (id: string, text: string, isError = false): LogEntry => ({
  id,
  at,
  kind: 'tool_result',
  text,
  isError
});
const message = (id: string, text: string): LogEntry => ({ id, at, kind: 'message', text });

describe('foldLog', () => {
  test('thoughts in a row are one block with their count, and a message between splits them', () => {
    expect(foldLog([thinking('1'), thinking('2'), message('3', 'Hello'), thinking('4')])).toEqual([
      { kind: 'thinking', id: '1', count: 2 },
      { kind: 'message', id: '3', text: 'Hello' },
      { kind: 'thinking', id: '4', count: 1 }
    ]);
  });

  test('a tool call has no result while it runs, then takes the one that follows', () => {
    const call = { kind: 'tool' as const, id: '1', name: 'bash', summary: '1' };
    expect(foldLog([tool('1')])).toEqual([{ ...call, result: null }]);
    expect(foldLog([tool('1'), result('2', 'no such file', true)])).toEqual([
      { ...call, result: { text: 'no such file', isError: true } }
    ]);
  });

  test('a result goes to the latest call still without one', () => {
    const blocks = foldLog([tool('1'), tool('2'), result('3', 'first'), result('4', 'second')]);
    expect(blocks.map((block) => (block.kind === 'tool' ? block.result?.text : null))).toEqual([
      'second',
      'first'
    ]);
  });

  test('a result no call waits for and a status show nothing', () => {
    expect(foldLog([result('1', 'lost'), { id: '2', at, kind: 'status', status: 'idle' }])).toEqual(
      []
    );
  });

  test('what Officina wrote and the submitted result keep their own words', () => {
    const payload = { number: 7, url: 'https://github.com/o/r/pull/7' };
    expect(
      foldLog([
        { id: '1', at, kind: 'brief', text: 'Build it' },
        { id: '2', at, kind: 'submitted', outcome: 'built' },
        { id: '3', at, kind: 'feedback', text: 'Missing title' },
        { id: '4', at, kind: 'error', text: 'Session ended' },
        { id: '5', at, kind: 'officina', type: 'pull_request_opened', payload }
      ])
    ).toEqual([
      { kind: 'brief', id: '1', text: 'Build it' },
      { kind: 'submitted', id: '2', outcome: 'built' },
      { kind: 'feedback', id: '3', text: 'Missing title' },
      { kind: 'error', id: '4', text: 'Session ended' },
      { kind: 'officina', id: '5', type: 'pull_request_opened', payload }
    ]);
  });
});
