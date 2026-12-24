import { randomBytes } from 'node:crypto';
import {
  SESSION_TTL_MS,
  consumeOAuthState,
  createOAuthState,
  createSession,
  endSession,
  githubLoginOf,
  loginLinkMember,
  memberForSession,
  recordAccessEvent,
  redeemLoginLink,
  spendOAuthState,
  unlinkGitHubAccount
} from '@officina/db';
import { Elysia } from 'elysia';
import { z } from 'zod';
import type { BoardApiDependencies } from './api-dependencies';
import type { GitHubSignInProblem } from './github-accounts';
import { HttpError, mutation, parse } from './http';
import { readCookie, sessionCookie } from './session-cookie';
import { signedIn } from './session-viewer';

const OAUTH_COOKIE = 'officina_oauth';

/** Where a GitHub sign-in returns to, such as the connector's consent page. */
const NEXT_COOKIE = 'officina_next';

const OAUTH_TTL_MS = 10 * 60 * 1000;

/**
 * A sign-in needs no session, so its state is not stored when the flow starts (anyone could fill
 * the table): it carries its own expiry, is bound to the browser by the cookie, and is recorded
 * once GitHub accepts the code that came back with it, before anything else is written.
 */
const SIGNIN_PREFIX = 's.';

const signinState = () =>
  `${SIGNIN_PREFIX}${Date.now() + OAUTH_TTL_MS}.${randomBytes(24).toString('base64url')}`;

const signinExpiry = (state: string): Date | null => {
  const expires = Number(state.slice(SIGNIN_PREFIX.length).split('.')[0]);
  return Number.isSafeInteger(expires) &&
    expires > Date.now() &&
    expires <= Date.now() + OAUTH_TTL_MS
    ? new Date(expires)
    : null;
};

/** Stands for this site when a path is resolved; never used as an address. */
const HERE = 'http://officina.invalid';

/**
 * Only a path on this site, so a sign-in can never be turned into a redirect elsewhere. The value is
 * resolved the way a browser resolves a `Location` (which drops tabs and newlines, reads `\` as `/`
 * and removes dot segments), and anything that lands on another origin is refused, as is a
 * resolution that starts with two slashes, which the browser would read as another host; what is
 * returned is that resolution.
 */
const localPath = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 4_000) return null;
  const url = URL.parse(value, HERE);
  if (!url || url.origin !== HERE) return null;
  const path = `${url.pathname}${url.search}${url.hash}`;
  return /^\/[/\\]/.test(path) ? null : path;
};

const redeemSchema = z.strictObject({
  token: z.string().min(20).max(200),
  replace: z.boolean().default(false)
});

/** A cookie only the GitHub sign-in reads, for as long as its state lives. */
const oauthCookie = (name: string, value: string, secure: boolean) =>
  [
    `${name}=${value}`,
    'Path=/auth/github',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${OAUTH_TTL_MS / 1000}`,
    secure ? 'Secure' : null
  ]
    .filter(Boolean)
    .join('; ');

const clearedCookie = (name: string) =>
  `${name}=; Path=/auth/github; HttpOnly; SameSite=Lax; Max-Age=0`;

const CLEAR_STATE = clearedCookie(OAUTH_COOKIE);
const CLEAR_NEXT = clearedCookie(NEXT_COOKIE);

const redirect = (location: string, cookies: readonly string[] = []) => {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
};

const signInFailed = (problem: GitHubSignInProblem, next = '/') =>
  redirect(`/signin?error=${problem}${next === '/' ? '' : `&next=${encodeURIComponent(next)}`}`, [
    CLEAR_STATE,
    CLEAR_NEXT
  ]);

/** Where the person was going when they signed in, or the board when the cookie holds no such path. */
const nextPath = (request: Request): string => {
  const raw = readCookie(request, NEXT_COOKIE);
  if (!raw) return '/';
  try {
    return localPath(decodeURIComponent(raw)) ?? '/';
  } catch {
    // Not a value `/auth/github/start` wrote: it does not decode.
    return '/';
  }
};

/** What GitHub sent back: its code, and the state this browser started the sign-in with. */
interface GitHubAnswer {
  readonly code: string;
  readonly state: string;
}

/** GitHub's answer to the flow this browser started, or why it is none, as the sign-in page words it. */
const answerTo = (
  request: Request,
  { code, state }: Record<string, unknown>
): GitHubAnswer | GitHubSignInProblem => {
  if (typeof state !== 'string' || !state || readCookie(request, OAUTH_COOKIE) !== state)
    return 'github_mismatch';
  // GitHub answers without a code when the person declines on its page.
  return typeof code === 'string' && code ? { code, state } : 'github_not_completed';
};

/** Signing in and out: a one-time link, or GitHub with an account linked before. */
export const createAuthRoutes = (deps: BoardApiDependencies) => {
  const { pool } = deps;
  const secure = deps.publicUrl.startsWith('https://');

  const githubLogin = () => {
    if (!deps.githubLogin) throw new HttpError(404, 'GitHub sign-in is not configured');
    return deps.githubLogin;
  };

  /** Signs in the member an earlier link connected to this GitHub account. */
  const finishSignIn = async ({ code, state }: GitHubAnswer, next: string) => {
    const expiresAt = signinExpiry(state);
    if (!expiresAt) return signInFailed('github_expired', next);
    const result = await githubLogin().accounts.complete(code, null, () =>
      spendOAuthState(pool, state, expiresAt)
    );
    if (!result.ok) return signInFailed(result.problem, next);
    const session = await createSession(pool, result.memberId);
    await recordAccessEvent(pool, {
      memberId: result.memberId,
      type: 'signed_in',
      detail: { method: 'github', login: result.login }
    });
    return redirect(next, [
      CLEAR_STATE,
      CLEAR_NEXT,
      sessionCookie(session, SESSION_TTL_MS, secure)
    ]);
  };

  /** Connects the GitHub account to the member who started the flow from the board. */
  const finishLink = async ({ code, state }: GitHubAnswer) => {
    const consumed = await consumeOAuthState(pool, state);
    if (!consumed) return signInFailed('github_expired');
    const result = await githubLogin().accounts.complete(code, consumed.memberId);
    return result.ok ? redirect('/?github=linked', [CLEAR_STATE]) : signInFailed(result.problem);
  };

  return (
    new Elysia()
      .post('/auth/redeem', async ({ body, request, set }) => {
        mutation(request);
        const { token, replace } = parse(redeemSchema, body);
        // A link for someone else never replaces the session this browser holds without a click.
        const current = readCookie(request);
        const signedInAs = current && !replace ? await memberForSession(pool, current) : null;
        if (signedInAs) {
          const linkFor = await loginLinkMember(pool, token);
          if (linkFor && linkFor !== signedInAs.id)
            throw new HttpError(409, 'this link signs in someone else');
        }
        const redeemed = await redeemLoginLink(pool, token);
        if (!redeemed)
          throw new HttpError(410, 'this sign-in link was already used or has expired');
        set.headers['set-cookie'] = sessionCookie(redeemed.sessionToken, SESSION_TTL_MS, secure);
        return { ok: true };
      })
      .post('/auth/sign-out', async ({ request, set }) => {
        mutation(request);
        const token = readCookie(request);
        const member = token ? await memberForSession(pool, token) : null;
        if (token) await endSession(pool, token);
        if (member) await recordAccessEvent(pool, { memberId: member.id, type: 'signed_out' });
        set.headers['set-cookie'] = sessionCookie('', 0, secure);
        return { ok: true };
      })
      .get('/auth/options', () => ({ github: Boolean(deps.githubLogin) }))
      // GitHub authorization: a link from the sign-in page signs in with an account linked before.
      // The state is single-use and bound to this browser by a cookie.
      .get('/auth/github/start', ({ query }) => {
        const state = signinState();
        const next = localPath(query.next);
        return redirect(githubLogin().authorizeUrl(state), [
          oauthCookie(OAUTH_COOKIE, state, secure),
          oauthCookie(NEXT_COOKIE, next ? encodeURIComponent(next) : '', secure)
        ]);
      })
      // Connecting the signed-in member's own account is a write, so it starts from the board.
      .post('/auth/github/link', async ({ request, set }) => {
        mutation(request);
        const authorizeUrl = githubLogin().authorizeUrl;
        const memberId = (await signedIn(pool, request)).member.id;
        const state = randomBytes(24).toString('base64url');
        await createOAuthState(pool, state, memberId, OAUTH_TTL_MS);
        set.headers['set-cookie'] = [
          oauthCookie(OAUTH_COOKIE, state, secure),
          oauthCookie(NEXT_COOKIE, '', secure)
        ];
        return { redirect: authorizeUrl(state) };
      })
      .get('/auth/github/callback', async ({ request, query }) => {
        // Refused before anything is read, when GitHub sign-in is off.
        githubLogin();
        const answer = answerTo(request, query);
        const next = nextPath(request);
        if (typeof answer === 'string') return signInFailed(answer, next);
        return answer.state.startsWith(SIGNIN_PREFIX)
          ? finishSignIn(answer, next)
          : finishLink(answer);
      })
      .post('/auth/github/unlink', async ({ request }) => {
        mutation(request);
        const signed = await signedIn(pool, request);
        const login = await githubLoginOf(pool, signed.member.id);
        await unlinkGitHubAccount(pool, signed.member.id);
        if (login)
          await recordAccessEvent(pool, {
            memberId: signed.member.id,
            type: 'github_unlinked',
            detail: { login }
          });
        return { ok: true };
      })
  );
};
