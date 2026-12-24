import { randomBytes, randomUUID } from 'node:crypto';
import type { ConnectedApp } from '@officina/core';
import type { Pool, PoolClient } from 'pg';
import { hashToken, newToken } from './auth';
import { recordAccessEvent, recordConnectorUse } from './access';
import { inTransaction } from './transactions';

type Queryable = Pool | PoolClient;

export interface ConnectorClient {
  readonly id: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
}

/** How long a registered client may wait for its first authorization before it is purged. */
export const UNUSED_CLIENT_RETENTION = '1 day';

/**
 * How many registered clients may wait for their first authorization at once. Registering needs no
 * account, so this bounds what anyone can store; an app authorizes moments after it registers.
 */
export const UNUSED_CLIENT_LIMIT = 1_000;

/**
 * A client `c` that never completed an authorization: no code was issued to it, no token, and the
 * access log has no use of it. Its codes and tokens alone do not say: they go once they expire or
 * the member disconnects the app, which then comes back with the registration it kept.
 */
const UNUSED_CLIENT = `not exists (select 1 from connector_tokens t where t.client_id = c.id)
  and not exists (select 1 from connector_codes k where k.client_id = c.id)
  and not exists (select 1 from access_events a
    where a.type = 'connector_used' and a.detail->>'clientId' = c.id)`;

/**
 * Registers a client, or `null` when `UNUSED_CLIENT_LIMIT` clients already wait for their first
 * authorization. Registrations take one lock in turn, so two at once cannot both take the last
 * place.
 */
export const registerConnectorClient = (
  pool: Pool,
  input: { name: string; redirectUris: readonly string[] }
) =>
  inTransaction(pool, async (client): Promise<ConnectorClient | null> => {
    await client.query("select pg_advisory_xact_lock(hashtextextended('connector_register', 0))");
    const waiting = (
      await client.query(`select 1 from connector_clients c where ${UNUSED_CLIENT} limit $1`, [
        UNUSED_CLIENT_LIMIT
      ])
    ).rowCount;
    if ((waiting ?? 0) >= UNUSED_CLIENT_LIMIT) return null;
    const id = `oc_${randomBytes(18).toString('base64url')}`;
    await client.query(
      'insert into connector_clients (id, name, redirect_uris) values ($1, $2, $3)',
      [id, input.name, input.redirectUris]
    );
    return { id, name: input.name, redirectUris: input.redirectUris };
  });

export const loadConnectorClient = async (
  db: Queryable,
  id: string
): Promise<ConnectorClient | null> =>
  (
    await db.query<ConnectorClient>(
      `select id, name, redirect_uris as "redirectUris" from connector_clients where id = $1`,
      [id]
    )
  ).rows[0] ?? null;

export interface AuthorizationGrant {
  readonly clientId: string;
  readonly memberId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
}

/** A one-time authorization code for a member's consent; only its hash is stored. */
export const createConnectorCode = async (
  db: Queryable,
  grant: AuthorizationGrant,
  ttlMs: number
): Promise<string> => {
  const code = newToken();
  await db.query(
    `insert into connector_codes
       (code_hash, client_id, member_id, redirect_uri, code_challenge, resource, expires_at)
     values ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))`,
    [
      hashToken(code),
      grant.clientId,
      grant.memberId,
      grant.redirectUri,
      grant.codeChallenge,
      grant.resource,
      ttlMs / 1000
    ]
  );
  return code;
};

export interface ConnectorTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
}

/** A fresh access and refresh token for a grant; a new grant when `grantId` is not given. */
export const issueConnectorTokens = async (
  db: Queryable,
  input: {
    clientId: string;
    memberId: string;
    resource: string;
    grantId?: string;
    accessTtlMs: number;
    refreshTtlMs: number;
  }
): Promise<ConnectorTokens> => {
  const grantId = input.grantId ?? randomUUID();
  const accessToken = newToken();
  const refreshToken = newToken();
  await db.query(
    `insert into connector_tokens
       (token_hash, kind, grant_id, client_id, member_id, resource, expires_at)
     values ($1, 'access', $3, $4, $5, $6, now() + make_interval(secs => $7)),
            ($2, 'refresh', $3, $4, $5, $6, now() + make_interval(secs => $8))`,
    [
      hashToken(accessToken),
      hashToken(refreshToken),
      grantId,
      input.clientId,
      input.memberId,
      input.resource,
      input.accessTtlMs / 1000,
      input.refreshTtlMs / 1000
    ]
  );
  // A token is issued when the app first connects and each time it refreshes while in use.
  await recordConnectorUse(db, {
    memberId: input.memberId,
    clientId: input.clientId,
    clientName: await clientName(db, input.clientId)
  });
  return { accessToken, refreshToken };
};

const clientName = async (db: Queryable, clientId: string): Promise<string> =>
  (await db.query<{ name: string }>('select name from connector_clients where id = $1', [clientId]))
    .rows[0]?.name ?? 'an app';

/**
 * Serializes everything that changes one grant's tokens, rotation and revocation alike: each takes
 * this lock before touching the rows, so a revoke waits for a rotation in flight and then deletes
 * the tokens it issued too.
 */
export const lockConnectorGrant = async (client: PoolClient, grantId: string) => {
  await client.query(
    "select pg_advisory_xact_lock(hashtextextended('connector_grant:' || $1, 0))",
    [grantId]
  );
};

/**
 * Ends a grant whose spent code or refresh token was presented again: it leaked or was replayed, so
 * every token of the grant is deleted and both parties must authorize again. The caller holds the
 * grant's lock. Only a grant that still had tokens is recorded as lost.
 */
const revokeReplayedGrant = async (
  client: PoolClient,
  grant: { grantId: string; memberId: string; clientId: string },
  reason: 'replayed_token' | 'replayed_code'
) => {
  const { rowCount } = await client.query('delete from connector_tokens where grant_id = $1', [
    grant.grantId
  ]);
  if (!rowCount) return;
  await recordAccessEvent(client, {
    memberId: grant.memberId,
    type: 'connector_revoked',
    detail: { client: await clientName(client, grant.clientId), reason }
  });
};

/**
 * Redeems an authorization code: it works once, before it expires, only for the client it was
 * issued to, and only when `accepts` the grant it carries (the caller checks the redirect, PKCE
 * verifier and resource). Redeeming it opens a new grant with its first tokens, and the code
 * remembers that grant: presented again, it revokes the grant (RFC 6749, 4.1.2). The code's row is
 * held for the whole transaction, so a second use waits for the first and sees every token it
 * issued.
 */
export const redeemConnectorCode = (
  pool: Pool,
  code: string,
  input: {
    clientId: string;
    accepts: (grant: AuthorizationGrant) => boolean;
    accessTtlMs: number;
    refreshTtlMs: number;
  }
) =>
  inTransaction(pool, async (client): Promise<ConnectorTokens | null> => {
    const found = (
      await client.query<AuthorizationGrant & { grantId: string | null; spent: boolean }>(
        `select client_id as "clientId", member_id as "memberId", redirect_uri as "redirectUri",
           code_challenge as "codeChallenge", resource, grant_id as "grantId",
           used_at is not null as spent
         from connector_codes
         where code_hash = $1 and client_id = $2 and expires_at > now()
         for update`,
        [hashToken(code), input.clientId]
      )
    ).rows[0];
    if (!found) return null;
    if (found.spent) {
      if (found.grantId) {
        // The code's row first, then the grant: no other path takes them the other way round.
        await lockConnectorGrant(client, found.grantId);
        await revokeReplayedGrant(
          client,
          { grantId: found.grantId, memberId: found.memberId, clientId: input.clientId },
          'replayed_code'
        );
      }
      return null;
    }
    const grantId = input.accepts(found) ? randomUUID() : null;
    await client.query(
      'update connector_codes set used_at = now(), grant_id = $2 where code_hash = $1',
      [hashToken(code), grantId]
    );
    if (!grantId) return null;
    return issueConnectorTokens(client, {
      clientId: input.clientId,
      memberId: found.memberId,
      resource: found.resource,
      grantId,
      accessTtlMs: input.accessTtlMs,
      refreshTtlMs: input.refreshTtlMs
    });
  });

/**
 * Rotates a refresh token of the given client: spends it and issues the grant's next access and
 * refresh tokens, in one transaction that holds the token's row. A token presented a second time
 * means it leaked or was replayed, so the whole grant is revoked and both parties must authorize
 * again. The row lock makes a concurrent use wait and then see the token spent, so two requests
 * can never both rotate it, and a replay never misses tokens issued meanwhile.
 */
export const rotateConnectorRefreshToken = async (
  pool: Pool,
  token: string,
  input: { clientId: string; accessTtlMs: number; refreshTtlMs: number }
): Promise<ConnectorTokens | null> =>
  inTransaction(pool, async (client) => {
    // The grant first, then its row: the same order a revoke takes, so the two never deadlock.
    const grantId = (
      await client.query<{ grant_id: string }>(
        `select grant_id from connector_tokens
         where token_hash = $1 and kind = 'refresh' and client_id = $2`,
        [hashToken(token), input.clientId]
      )
    ).rows[0]?.grant_id;
    if (!grantId) return null;
    await lockConnectorGrant(client, grantId);
    const found = (
      await client.query<{
        grantId: string;
        memberId: string;
        resource: string;
        spent: boolean;
      }>(
        `select grant_id as "grantId", member_id as "memberId", resource,
           used_at is not null as spent
         from connector_tokens
         where token_hash = $1 and kind = 'refresh' and client_id = $2 and expires_at > now()
         for update`,
        [hashToken(token), input.clientId]
      )
    ).rows[0];
    if (!found) return null;
    if (found.spent) {
      await revokeReplayedGrant(client, { ...found, clientId: input.clientId }, 'replayed_token');
      return null;
    }
    await client.query('update connector_tokens set used_at = now() where token_hash = $1', [
      hashToken(token)
    ]);
    return issueConnectorTokens(client, {
      clientId: input.clientId,
      memberId: found.memberId,
      resource: found.resource,
      grantId: found.grantId,
      accessTtlMs: input.accessTtlMs,
      refreshTtlMs: input.refreshTtlMs
    });
  });

/**
 * The member an access token acts for, when it is live and was issued for `resource`, and the app
 * acting for them: the token's grant, with the name its client registered under.
 */
export const memberForConnectorToken = async (
  db: Queryable,
  token: string,
  resource: string
): Promise<{ memberId: string; via: ConnectedApp } | null> => {
  const found = (
    await db.query<{ memberId: string; grantId: string; name: string }>(
      `select t.member_id as "memberId", t.grant_id as "grantId", c.name
       from connector_tokens t join connector_clients c on c.id = t.client_id
       where t.token_hash = $1 and t.kind = 'access' and t.resource = $2 and t.expires_at > now()`,
      [hashToken(token), resource]
    )
  ).rows[0];
  return found
    ? { memberId: found.memberId, via: { grantId: found.grantId, name: found.name } }
    : null;
};

export interface ConnectorGrant {
  readonly grantId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
  /** When the app last got a token for this grant: when it was allowed, or last refreshed. */
  readonly renewedAt: Date;
}

/** The apps a member allowed that can still act for them, one row per grant. */
export const listConnectorGrants = async (
  db: Queryable,
  memberId: string
): Promise<ConnectorGrant[]> =>
  (
    await db.query<ConnectorGrant>(
      `select t.grant_id as "grantId", c.name as "clientName", c.redirect_uris as "redirectUris",
         max(t.created_at) as "renewedAt"
       from connector_tokens t join connector_clients c on c.id = t.client_id
       where t.member_id = $1 and t.expires_at > now()
       group by t.grant_id, c.name, c.redirect_uris
       order by max(t.created_at) desc`,
      [memberId]
    )
  ).rows;

/**
 * Revokes one of a member's grants: every token it issued stops working at once, and the access log
 * records it in the same transaction.
 */
export const revokeConnectorGrant = (pool: Pool, memberId: string, grantId: string) =>
  inTransaction(pool, async (client): Promise<boolean> => {
    await lockConnectorGrant(client, grantId);
    const { rows } = await client.query<{ client_id: string }>(
      'delete from connector_tokens where grant_id = $1 and member_id = $2 returning client_id',
      [grantId, memberId]
    );
    const clientId = rows[0]?.client_id;
    if (!clientId) return false;
    await recordAccessEvent(client, {
      memberId,
      type: 'connector_revoked',
      detail: { client: await clientName(client, clientId), reason: 'revoked' }
    });
    return true;
  });

/**
 * Deletes codes and tokens that can no longer be used, and clients that registered but never
 * completed an authorization within `UNUSED_CLIENT_RETENTION`, since registering needs no account.
 */
export const purgeConnectorCredentials = async (db: Queryable): Promise<number> => {
  // A spent code or refresh token is kept until it expires: presenting it again is how a replay is
  // caught.
  const codes = await db.query('delete from connector_codes where expires_at <= now()');
  const tokens = await db.query('delete from connector_tokens where expires_at <= now()');
  const clients = await db.query(
    `delete from connector_clients c where c.created_at < now() - $1::interval and ${UNUSED_CLIENT}`,
    [UNUSED_CLIENT_RETENTION]
  );
  return (codes.rowCount ?? 0) + (tokens.rowCount ?? 0) + (clients.rowCount ?? 0);
};
