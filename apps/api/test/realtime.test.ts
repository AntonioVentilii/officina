import { afterEach, expect, test } from 'bun:test';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { Pool } from 'pg';
import { startRealtime } from '../src/realtime';

const LIMITS = { query_timeout: 500, connectionTimeoutMillis: 500 };

let server: Server;

afterEach(() => {
  server.close();
});

/** Starts the hub on a database that `answer` plays, and gives what the hub logs, as it logs it. */
const listenTo = async (answer: (socket: Socket, request: string) => void) => {
  server = createServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (chunk) => answer(socket, chunk.toString('latin1')));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const connectionString = `postgres://me@127.0.0.1:${(server.address() as AddressInfo).port}/none`;
  const logged = Promise.withResolvers<string>();
  const hub = await startRealtime({
    connectionString,
    pool: new Pool({ connectionString }),
    log: logged.resolve,
    keepaliveMs: 600,
    limits: LIMITS
  });
  return { hub, logged: logged.promise };
};

/** One message of the Postgres protocol: its type, its length and its body. */
const message = (type: string, body: string) => {
  const length = Buffer.alloc(4);
  length.writeInt32BE(body.length + 4);
  return Buffer.concat([Buffer.from(type), length, Buffer.from(body, 'latin1')]);
};
const SIGNED_IN = message('R', '\0\0\0\0');
const LISTENING = message('C', 'LISTEN\0');
const READY = message('Z', 'I');

test('a database that never answers does not hold the start, and is tried again', async () => {
  const { hub, logged } = await listenTo(() => {});
  expect(await logged).toBe('realtime connect failed');
  await hub.close();
});

test('a connection that goes silent while it listens is given up', async () => {
  const { hub, logged } = await listenTo((socket, request) => {
    if (request.includes('user')) socket.write(Buffer.concat([SIGNED_IN, READY]));
    if (request.includes('listen ')) socket.write(Buffer.concat([LISTENING, READY]));
  });
  expect(await logged).toBe('realtime connection silent');
  await hub.close();
});
