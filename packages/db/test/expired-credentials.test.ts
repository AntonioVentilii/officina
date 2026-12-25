import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  consumeOAuthState,
  createConnectorCode,
  createOAuthState,
  createSession,
  issueConnectorTokens,
  listConnectorGrants,
  memberForConnectorToken,
  memberForSession,
  redeemConnectorCode,
  registerConnectorClient,
  rotateConnectorRefreshToken
} from '../src';
import { resetAndSeed, type Seeded } from './seed';

const url = process.env.TEST_DATABASE_URL;

const LIVE_MS = 60_000;
const EXPIRED_MS = -1_000;
const RESOURCE = 'https://officina.example/mcp';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

describe.skipIf(!url)('a credential past its expiry', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  const registerApp = async (): Promise<string> => {
    const app = await registerConnectorClient(pool, { name: 'Claude', redirectUris: [CALLBACK] });
    if (!app) throw new Error('the app was not registered');
    return app.id;
  };

  const issue = (clientId: string, ttl: { accessTtlMs: number; refreshTtlMs: number }) =>
    issueConnectorTokens(pool, {
      clientId,
      memberId: seeded.ownerId,
      resource: RESOURCE,
      grantId: randomUUID(),
      ...ttl
    });

  test('an expired session signs nobody in', async () => {
    const session = await createSession(pool, seeded.ownerId);
    expect((await memberForSession(pool, session))?.id).toBe(seeded.ownerId);

    await pool.query('update sessions set expires_at = now()');
    expect(await memberForSession(pool, session)).toBeNull();
  });

  test('an expired state connects no GitHub account', async () => {
    await createOAuthState(pool, 'live', seeded.ownerId, LIVE_MS);
    await createOAuthState(pool, 'expired', seeded.ownerId, EXPIRED_MS);
    expect(await consumeOAuthState(pool, 'live')).toEqual({ memberId: seeded.ownerId });
    expect(await consumeOAuthState(pool, 'expired')).toBeNull();
  });

  test('an expired authorization code gets no tokens', async () => {
    const clientId = await registerApp();
    const redeem = async (ttlMs: number) => {
      const code = await createConnectorCode(
        pool,
        {
          clientId,
          memberId: seeded.ownerId,
          redirectUri: CALLBACK,
          codeChallenge: 'challenge',
          resource: RESOURCE
        },
        ttlMs
      );
      return redeemConnectorCode(pool, code, {
        clientId,
        accepts: () => true,
        accessTtlMs: LIVE_MS,
        refreshTtlMs: LIVE_MS
      });
    };
    expect(await redeem(LIVE_MS)).not.toBeNull();
    expect(await redeem(EXPIRED_MS)).toBeNull();
  });

  test('an expired refresh token gets no new tokens', async () => {
    const clientId = await registerApp();
    const rotate = async (refreshTtlMs: number) => {
      const { refreshToken } = await issue(clientId, { accessTtlMs: LIVE_MS, refreshTtlMs });
      return rotateConnectorRefreshToken(pool, refreshToken, {
        clientId,
        accessTtlMs: LIVE_MS,
        refreshTtlMs: LIVE_MS
      });
    };
    expect(await rotate(LIVE_MS)).not.toBeNull();
    expect(await rotate(EXPIRED_MS)).toBeNull();
  });

  test('an expired access token acts for nobody, though its refresh token is still live', async () => {
    const clientId = await registerApp();
    const memberWith = async (accessTtlMs: number) => {
      const { accessToken } = await issue(clientId, { accessTtlMs, refreshTtlMs: LIVE_MS });
      return (await memberForConnectorToken(pool, accessToken, RESOURCE))?.memberId;
    };
    expect(await memberWith(LIVE_MS)).toBe(seeded.ownerId);
    expect(await memberWith(EXPIRED_MS)).toBeUndefined();
  });

  test('a refresh token only gets new tokens: it is no access token', async () => {
    const { refreshToken } = await issue(await registerApp(), {
      accessTtlMs: LIVE_MS,
      refreshTtlMs: LIVE_MS
    });
    expect(await memberForConnectorToken(pool, refreshToken, RESOURCE)).toBeNull();
  });

  test('an app is listed while one of its tokens is live, and no longer once all expired', async () => {
    await issue(await registerApp(), { accessTtlMs: EXPIRED_MS, refreshTtlMs: LIVE_MS });
    expect(await listConnectorGrants(pool, seeded.ownerId)).toHaveLength(1);

    await pool.query('update connector_tokens set expires_at = now()');
    expect(await listConnectorGrants(pool, seeded.ownerId)).toEqual([]);
  });
});
