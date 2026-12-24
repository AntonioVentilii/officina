import { describe, expect, test } from 'bun:test';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import {
  COMPARE_FILE_LIMIT,
  GitHubError,
  RefreshTokenRefused,
  changeFingerprint,
  createAppJwt,
  createGitHubAsUser,
  createGitHubClient,
  createGitHubUserAuth
} from '../src';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

interface Call {
  method: string;
  url: string;
  query: string;
  authorization: string | null;
  body: unknown;
}

/** A fetch stand-in that answers by `METHOD path` and records every request. */
const fakeGitHub = (routes: Record<string, () => Response>) => {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input.toString());
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    calls.push({
      method,
      url: url.pathname,
      query: url.search,
      authorization: headers.get('authorization'),
      body: init?.body ? JSON.parse(init.body as string) : undefined
    });
    const route = routes[`${method} ${url.pathname}`];
    return route ? route() : new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
};

const json = (body: unknown, status = 200) => Response.json(body, { status });

const tokenRoute = (expiresAt: string) => () =>
  json({ token: `ghs_${Math.random()}`, expires_at: expiresAt }, 201);

describe('app JWT', () => {
  test('is signed with the app key and carries a short, backdated lifetime', () => {
    const jwt = createAppJwt('4965437', privateKeyPem, 1_000_000);
    const [header, payload, signature] = jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT'
    });
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({
      iat: 999_940,
      exp: 1_000_540,
      iss: '4965437'
    });
    const valid = createVerify('RSA-SHA256')
      .update(`${header}.${payload}`)
      .verify(publicKey, signature, 'base64url');
    expect(valid).toBe(true);
  });
});

describe('GitHub client', () => {
  const ref = { installationId: 99, repo: 'ViciApp/vici-app' };

  test('scopes installation tokens to one repository and reuses them until near expiry', async () => {
    let nowMs = Date.parse('2026-09-16T12:00:00Z');
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2026-09-16T13:00:00Z')
    });
    const client = createGitHubClient({
      appId: '1',
      privateKeyPem,
      fetch: fetchImpl,
      now: () => nowMs
    });

    const first = await client.installationToken(ref);
    expect(await client.installationToken(ref)).toBe(first);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ repositories: ['vici-app'] });
    expect(calls[0]!.authorization).toStartWith('Bearer ey');

    const readOnly = await client.installationToken(ref, { contents: 'read' });
    expect(readOnly).not.toBe(first);
    expect(calls[1]!.body).toEqual({
      repositories: ['vici-app'],
      permissions: { contents: 'read' }
    });

    nowMs = Date.parse('2026-09-16T12:56:00Z');
    expect(await client.installationToken(ref)).not.toBe(first);
    expect(calls).toHaveLength(3);
  });

  test('push facts come from the branch head and the compare, counting renames under both names and as added', async () => {
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/branches/officina%2F12-copy': () =>
        json({ commit: { sha: 'headsha' } }),
      'GET /repos/ViciApp/vici-app/compare/main...headsha': () =>
        json({
          files: [
            { filename: 'src/lib/constants/messages/en.ts', status: 'modified', changes: 4 },
            {
              filename: 'src/lib/moved.ts',
              previous_filename: 'src/satellite/moved.ts',
              status: 'renamed',
              changes: 0
            },
            { filename: 'src/lib/new.ts', status: 'added', changes: 0 },
            { filename: 'src/lib/gone.ts', status: 'removed', changes: 0 }
          ]
        })
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const facts = await client.pushFacts({ ...ref, base: 'main', branch: 'officina/12-copy' });
    expect(facts).toEqual({
      headSha: 'headsha',
      changedPaths: [
        'src/lib/constants/messages/en.ts',
        'src/lib/moved.ts',
        'src/satellite/moved.ts',
        'src/lib/new.ts',
        'src/lib/gone.ts'
      ],
      addedPaths: ['src/lib/moved.ts', 'src/lib/new.ts'],
      diffLines: 4
    });
    const reads = calls.filter((call) => call.method === 'GET');
    expect(reads).toHaveLength(2);
    expect(reads.every((call) => call.authorization?.startsWith('Bearer ghs_'))).toBe(true);
  });

  test('what a head changes is read from the compare against the base, and a cut list says nothing', async () => {
    const files = [
      { filename: 'src/a.ts', status: 'modified', sha: 'blob-a' },
      { filename: 'src/b.ts', status: 'added', sha: 'blob-b' }
    ];
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/compare/release%2F1...head1': () => json({ files }),
      'GET /repos/ViciApp/vici-app/compare/release%2F1...head2': () =>
        json({ files: [...files].reverse() }),
      'GET /repos/ViciApp/vici-app/compare/release%2F1...big': () =>
        json({
          files: Array.from({ length: COMPARE_FILE_LIMIT }, (_, index) => ({
            filename: `f${index}.ts`,
            status: 'added',
            sha: `b${index}`
          }))
        }),
      'GET /repos/ViciApp/vici-app/compare/release%2F1...none': () => json({})
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const of = (head: string) => client.changeOf({ ...ref, base: 'release/1', head });
    expect(await of('head1')).toBe(changeFingerprint(files));
    expect(await of('head2')).toBe(await of('head1'));
    expect(await of('big')).toBeNull();
    expect(await of('none')).toBeNull();
    expect(calls.some((call) => call.url.endsWith('/compare/release%2F1...head1'))).toBe(true);
  });

  test('a ref snapshot holds every branch and tag of a repository with more than 100, read once', async () => {
    const refs = (kind: string, prefix: string) =>
      Array.from({ length: 143 }, (_, i) => ({
        ref: `refs/${kind}/${prefix}${i}`,
        object: { sha: `${kind}${i}` }
      }));
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/git/matching-refs/heads': () =>
        json(refs('heads', 'officina/task-')),
      'GET /repos/ViciApp/vici-app/git/matching-refs/tags': () => json(refs('tags', 'v'))
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const snapshot = await client.refSnapshot(ref);
    expect(Object.keys(snapshot.branches)).toHaveLength(143);
    expect(snapshot.branches['officina/task-142']).toBe('heads142');
    expect(Object.keys(snapshot.tags)).toHaveLength(143);
    expect(snapshot.tags['v142']).toBe('tags142');
    expect(calls.filter((call) => call.url.includes('/matching-refs/'))).toHaveLength(2);
  });

  test('a run token is new for every run and is revoked with itself', async () => {
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'DELETE /installation/token': () => new Response(null, { status: 204 })
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const cached = await client.installationToken(ref, { contents: 'write' });
    const first = await client.runToken(ref, { contents: 'write' });
    const second = await client.runToken(ref, { contents: 'write' });
    expect(new Set([cached, first, second]).size).toBe(3);
    expect(await client.installationToken(ref, { contents: 'write' })).toBe(cached);
    expect(calls[1]!.body).toEqual({
      repositories: ['vici-app'],
      permissions: { contents: 'write' }
    });

    await client.revokeToken(first);
    expect(calls.at(-1)).toMatchObject({
      method: 'DELETE',
      url: '/installation/token',
      authorization: `Bearer ${first}`
    });
  });

  test("the App's own login is read once, as GitHub shows its pushes", async () => {
    const { fetchImpl, calls } = fakeGitHub({ 'GET /app': () => json({ slug: 'officina' }) });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    expect(await client.appBotLogin()).toBe('officina[bot]');
    expect(await client.appBotLogin()).toBe('officina[bot]');
    expect(calls.filter((call) => call.url === '/app')).toHaveLength(1);
  });

  test("the App webhook's deliveries are read page by page until one is older than since", async () => {
    const since = Date.parse('2026-12-03T00:00:00Z');
    const raw = (id: number, deliveredAt: string, statusCode: number) => ({
      id,
      guid: `g${id}`,
      delivered_at: deliveredAt,
      status_code: statusCode,
      event: 'pull_request_review'
    });
    const next = (cursor: string) => ({
      link: `<https://api.github.com/app/hook/deliveries?per_page=100&cursor=${cursor}>; rel="next"`
    });
    const pages = [
      Response.json([raw(3, '2026-12-03T01:15:00Z', 200), raw(2, '2026-12-03T01:14:51Z', 502)], {
        headers: next('c2')
      }),
      Response.json([raw(1, '2026-12-03T00:00:00Z', 502), raw(0, '2026-12-02T23:59:59Z', 502)], {
        headers: next('c3')
      })
    ];
    const { fetchImpl, calls } = fakeGitHub({
      'GET /app/hook/deliveries': () => pages.shift() ?? json([]),
      'POST /app/hook/deliveries/2/attempts': () => json({}, 202)
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    expect(await client.webhookDeliveries(since)).toEqual([
      {
        id: '3',
        guid: 'g3',
        deliveredAt: Date.parse('2026-12-03T01:15:00Z'),
        statusCode: 200,
        event: 'pull_request_review'
      },
      {
        id: '2',
        guid: 'g2',
        deliveredAt: Date.parse('2026-12-03T01:14:51Z'),
        statusCode: 502,
        event: 'pull_request_review'
      },
      { id: '1', guid: 'g1', deliveredAt: since, statusCode: 502, event: 'pull_request_review' }
    ]);
    expect(calls.map((call) => call.query)).toEqual(['?per_page=100', '?per_page=100&cursor=c2']);
    await client.redeliverWebhook('2');
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/app/hook/deliveries/2/attempts' });
    for (const call of calls) expect(call.authorization).toStartWith('Bearer ey');
  });

  test("a delivery's id keeps every digit past 2^53, so its redelivery reaches the same delivery", async () => {
    const id = '3857446666604904417';
    const { fetchImpl, calls } = fakeGitHub({
      'GET /app/hook/deliveries': () =>
        new Response(
          `[{"id":${id},"guid":"g","delivered_at":"2026-12-03T14:59:00Z","status_code":502,"event":"push"}]`
        ),
      [`POST /app/hook/deliveries/${id}/attempts`]: () => json({}, 202)
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const [delivery] = await client.webhookDeliveries(Date.parse('2026-12-03T00:00:00Z'));
    expect(delivery?.id).toBe(id);
    await client.redeliverWebhook(id);
    expect(calls.at(-1)).toMatchObject({
      method: 'POST',
      url: `/app/hook/deliveries/${id}/attempts`
    });
  });

  test("a branch's activity names who changed it since the run began, and says when it may be cut", async () => {
    const nowMs = Date.parse('2026-11-14T12:00:00Z');
    const since = new Date('2026-11-14T11:00:00Z');
    const entry = (actor: string | null, after: string, timestamp: string) => ({
      actor: actor === null ? null : { login: actor },
      after,
      timestamp
    });
    let page = [
      entry('officina[bot]', 'evil', '2026-11-14T11:30:00Z'),
      entry('octocat', 'person1', '2026-11-14T11:10:00Z'),
      entry(null, 'ghost', '2026-11-14T11:05:00Z'),
      entry('officina[bot]', 'older', '2026-11-14T10:00:00Z')
    ];
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/activity': () => json(page)
    });
    const client = createGitHubClient({
      appId: '1',
      privateKeyPem,
      fetch: fetchImpl,
      now: () => nowMs
    });
    const read = () => client.refActivity({ ...ref, refName: 'refs/heads/feature/x', since });

    expect(await read()).toEqual({
      activities: [
        { actor: 'officina[bot]', after: 'evil' },
        { actor: 'octocat', after: 'person1' },
        { actor: null, after: 'ghost' }
      ],
      complete: true
    });
    const query = new URLSearchParams(calls.at(-1)!.query);
    expect(query.get('ref')).toBe('refs/heads/feature/x');
    expect(query.get('time_period')).toBe('day');
    expect(query.get('per_page')).toBe('100');

    page = Array.from({ length: 100 }, () => entry('octocat', 'person1', '2026-11-14T11:10:00Z'));
    expect((await read()).complete).toBe(false);
  });

  test('a commit is on a branch when the branch is it or descends from it', async () => {
    const check = async (answer: () => Response) => {
      const { fetchImpl, calls } = fakeGitHub({
        'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
        'GET /repos/ViciApp/vici-app/compare/t1...main': answer
      });
      const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
      const on = await client.isOnBranch({ ...ref, sha: 't1', branch: 'main' });
      expect(calls.at(-1)!.url).toBe('/repos/ViciApp/vici-app/compare/t1...main');
      return on;
    };
    expect(await check(() => json({ status: 'identical' }))).toBe(true);
    expect(await check(() => json({ status: 'ahead' }))).toBe(true);
    expect(await check(() => json({ status: 'behind' }))).toBe(false);
    expect(await check(() => json({ status: 'diverged' }))).toBe(false);
    expect(await check(() => new Response('No common ancestor', { status: 404 }))).toBe(false);
  });

  test('GitHub being down is an error, never an answer about a commit, a file or a person', async () => {
    const down = () => new Response('Bad gateway', { status: 502 });
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/compare/t1...main': down,
      'GET /repos/ViciApp/vici-app/contents/a.md': down,
      'GET /repos/ViciApp/vici-app/collaborators/ada/permission': down
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const refused = { status: 502 };
    await expect(client.isOnBranch({ ...ref, sha: 't1', branch: 'main' })).rejects.toMatchObject(
      refused
    );
    await expect(client.readFile({ ...ref, path: 'a.md', branch: 'main' })).rejects.toMatchObject(
      refused
    );
    await expect(client.canWrite({ ...ref, login: 'ada' })).rejects.toMatchObject(refused);
  });

  test('only a pull request merged on top of the old head counts as a merge', async () => {
    const merged = { merged_at: '2026-11-01', merge_commit_sha: 'm1', base: { ref: 'main' } };
    const check = async (status: string, pull: object = merged) => {
      const { fetchImpl } = fakeGitHub({
        'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
        'GET /repos/ViciApp/vici-app/compare/old...m1': () => json({ status }),
        'GET /repos/ViciApp/vici-app/commits/m1/pulls': () => json([pull])
      });
      const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
      return client.isPullRequestMerge({ ...ref, sha: 'm1', base: 'main', since: 'old' });
    };
    expect(await check('ahead')).toBe(true);
    // An older merge commit: the branch was rewritten back in history.
    expect(await check('behind')).toBe(false);
    expect(await check('diverged')).toBe(false);
    // A pull request that only holds the commit: still open, landed as another one, or elsewhere.
    expect(await check('ahead', { ...merged, merged_at: null })).toBe(false);
    expect(await check('ahead', { ...merged, merge_commit_sha: 'm2' })).toBe(false);
    expect(await check('ahead', { ...merged, base: { ref: 'release' } })).toBe(false);
  });

  test("a commit's parents and the paths it changes, a rename under both names", async () => {
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/commits/s1': () =>
        json({
          parents: [{ sha: 'h1' }],
          files: [
            { filename: 'docs/specs/a.md', status: 'modified' },
            { filename: 'src/b.ts', previous_filename: 'src/a.ts', status: 'renamed' }
          ]
        })
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    expect(await client.commitChanges({ ...ref, sha: 's1' })).toEqual({
      parents: ['h1'],
      paths: ['docs/specs/a.md', 'src/b.ts', 'src/a.ts']
    });
  });

  test('a new version of a file names the one it replaces', async () => {
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'PUT /repos/ViciApp/vici-app/contents/a.md': () => json({ commit: { sha: 'c1' } })
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const file = { ...ref, path: 'a.md', branch: 'b', text: 'new', message: 'docs: a' };
    await client.updateFile({ ...file, sha: 'blob1' });
    expect(calls.at(-1)!.body).toMatchObject({ sha: 'blob1', branch: 'b' });
  });

  test('a comparison without its file list reports an unbounded diff', async () => {
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/branches/officina%2Fbig': () => json({ commit: { sha: 'h' } }),
      'GET /repos/ViciApp/vici-app/compare/main...h': () => json({})
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const facts = await client.pushFacts({ ...ref, base: 'main', branch: 'officina/big' });
    expect(facts.diffLines).toBe(Number.MAX_SAFE_INTEGER);
  });

  test('a possibly truncated file list reports an unbounded diff', async () => {
    const files = Array.from({ length: COMPARE_FILE_LIMIT }, (_, index) => ({
      filename: `src/file${index}.ts`,
      changes: 1
    }));
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/branches/officina%2Fbig': () => json({ commit: { sha: 'h' } }),
      'GET /repos/ViciApp/vici-app/compare/main...h': () => json({ files })
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const facts = await client.pushFacts({ ...ref, base: 'main', branch: 'officina/big' });
    expect(facts.diffLines).toBe(Number.MAX_SAFE_INTEGER);
  });

  test('finds the installation, the default branch and file contents', async () => {
    const { fetchImpl, calls } = fakeGitHub({
      'GET /repos/ViciApp/vici-app/installation': () => json({ id: 99 }),
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app': () => json({ default_branch: 'main' }),
      'GET /repos/ViciApp/vici-app/contents/.github/officina.yml': () =>
        json({
          type: 'file',
          content: Buffer.from('version: 1\n').toString('base64'),
          encoding: 'base64',
          sha: 'blob1'
        }),
      'GET /repos/ViciApp/vici-app/contents/docs/ai/notes.md': () =>
        json([{ type: 'file', name: 'a.md', path: 'docs/ai/notes.md/a.md' }]),
      'GET /repos/ViciApp/vici-app/contents/vendor/lib': () =>
        json({ type: 'submodule', sha: 'commit1' })
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    expect(await client.repoInstallationId('ViciApp/vici-app')).toBe(99);
    expect(calls[0]!.authorization).toStartWith('Bearer ey');
    expect(await client.defaultBranch(ref)).toBe('main');
    expect(await client.fileContent({ ...ref, path: '.github/officina.yml', branch: 'main' })).toBe(
      'version: 1\n'
    );
    expect(await client.fileContent({ ...ref, path: 'missing.yml', branch: 'main' })).toBeNull();
    // A directory named like a page is not the page.
    expect(
      await client.fileContent({ ...ref, path: 'docs/ai/notes.md', branch: 'main' })
    ).toBeNull();
    // Nor is another repository held at a path.
    expect(await client.fileContent({ ...ref, path: 'vendor/lib', branch: 'main' })).toBeNull();
  });

  test('opens pull requests and surfaces GitHub errors with status and path', async () => {
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /repos/ViciApp/vici-app/pulls': () =>
        json({ number: 5, html_url: 'https://github.com/ViciApp/vici-app/pull/5' }, 201),
      'POST /repos/ViciApp/vici-app/issues/3/comments': () => json({ message: 'nope' }, 403)
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    expect(
      await client.openPullRequest({
        ...ref,
        base: 'main',
        branch: 'officina/12-copy',
        title: 'fix: copy',
        body: 'Closes #3'
      })
    ).toEqual({ number: 5, url: 'https://github.com/ViciApp/vici-app/pull/5' });
    expect(calls.at(-1)!.body).toEqual({
      base: 'main',
      head: 'officina/12-copy',
      title: 'fix: copy',
      body: 'Closes #3'
    });

    const failure = client.commentOnIssue({ ...ref, issueNumber: 3, body: 'hi' });
    await expect(failure).rejects.toBeInstanceOf(GitHubError);
    await expect(failure).rejects.toThrow('GitHub 403');
  });

  test('posts a comment, answers its id, and edits that comment later', async () => {
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /repos/ViciApp/vici-app/issues/42/comments': () => json({ id: 777 }, 201),
      'PATCH /repos/ViciApp/vici-app/issues/comments/777': () => json({ id: 777 })
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    expect(await client.commentOnIssue({ ...ref, issueNumber: 42, body: 'first' })).toEqual({
      id: 777
    });
    await client.editComment({ ...ref, commentId: 777, body: 'second' });
    expect(calls.at(-1)).toMatchObject({
      method: 'PATCH',
      url: '/repos/ViciApp/vici-app/issues/comments/777',
      body: { body: 'second' }
    });
  });

  test('remembers until when a rate limit refuses the App, and forgets it once that time passes', async () => {
    let nowMs = Date.parse('2026-09-16T12:00:00Z');
    const resetAt = Date.parse('2026-09-16T12:10:00Z');
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /repos/ViciApp/vici-app/issues/3/comments': () =>
        new Response('API rate limit exceeded', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetAt / 1000) }
        }),
      'POST /repos/ViciApp/vici-app/issues/4/comments': () => json({ message: 'nope' }, 403)
    });
    const client = createGitHubClient({
      appId: '1',
      privateKeyPem,
      fetch: fetchImpl,
      now: () => nowMs
    });
    expect(client.rateLimitedUntil()).toBeNull();

    // A refusal for a missing right is no rate limit.
    await expect(client.commentOnIssue({ ...ref, issueNumber: 4, body: 'hi' })).rejects.toThrow(
      'GitHub 403'
    );
    expect(client.rateLimitedUntil()).toBeNull();

    await expect(
      client.commentOnIssue({ ...ref, issueNumber: 3, body: 'hi' })
    ).rejects.toMatchObject({ resetAt });
    expect(client.rateLimitedUntil()).toBe(resetAt);
    nowMs = resetAt;
    expect(client.rateLimitedUntil()).toBeNull();
  });

  test('a secondary limit holds the App for its retry-after, counted on the client clock', async () => {
    const nowMs = Date.parse('2026-09-16T12:00:00Z');
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /repos/ViciApp/vici-app/issues/3/comments': () =>
        new Response('You have exceeded a secondary rate limit', {
          status: 403,
          headers: { 'retry-after': '60' }
        })
    });
    const client = createGitHubClient({
      appId: '1',
      privateKeyPem,
      fetch: fetchImpl,
      now: () => nowMs
    });
    await expect(
      client.commentOnIssue({ ...ref, issueNumber: 3, body: 'hi' })
    ).rejects.toMatchObject({ resetAt: nowMs + 60_000 });
    expect(client.rateLimitedUntil()).toBe(nowMs + 60_000);
  });

  test('opening a pull request again returns the one the first attempt opened', async () => {
    const opened: { number: number; html_url: string }[] = [];
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /repos/ViciApp/vici-app/pulls': () => {
        if (opened.length)
          return json(
            { message: 'A pull request already exists for ViciApp:officina/12-copy.' },
            422
          );
        opened.push({ number: 5, html_url: 'https://github.com/ViciApp/vici-app/pull/5' });
        return json(opened[0], 201);
      },
      'GET /repos/ViciApp/vici-app/pulls': () => json(opened)
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const input = { ...ref, base: 'main', branch: 'officina/12-copy', title: 't', body: 'b' };
    const first = await client.openPullRequest(input);
    expect(await client.openPullRequest(input)).toEqual(first);
    expect(opened).toHaveLength(1);
    expect(new URLSearchParams(calls.at(-1)!.query).get('head')).toBe('ViciApp:officina/12-copy');
  });

  test('a refused pull request with none open from its branch is still an error', async () => {
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /repos/ViciApp/vici-app/pulls': () => json({ message: 'No commits between' }, 422),
      'GET /repos/ViciApp/vici-app/pulls': () => json([])
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const opening = client.openPullRequest({
      ...ref,
      base: 'main',
      branch: 'b',
      title: 't',
      body: 'b'
    });
    await expect(opening).rejects.toThrow('GitHub 422');
  });

  test('finds the pull request from a branch to a base: the open one, else the newest, or none', async () => {
    const pull = (number: number, state: string, merged_at: string | null = null) => ({
      number,
      html_url: `https://github.com/ViciApp/vici-app/pull/${number}`,
      state,
      merged_at
    });
    let pulls = [pull(51, 'closed'), pull(50, 'open')];
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/pulls': () => json(pulls)
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const input = { ...ref, branch: 'officina/learning-1', base: 'main' };
    expect(await client.pullRequestFrom(input)).toEqual({
      number: 50,
      url: 'https://github.com/ViciApp/vici-app/pull/50',
      state: 'open'
    });
    const listed = new URLSearchParams(calls.at(-1)!.query);
    expect(calls.at(-1)!.url).toBe('/repos/ViciApp/vici-app/pulls');
    expect(listed.get('state')).toBe('all');
    expect(listed.get('head')).toBe('ViciApp:officina/learning-1');
    expect(listed.get('base')).toBe('main');
    expect(listed.get('sort')).toBe('created');
    expect(listed.get('direction')).toBe('desc');

    pulls = [pull(52, 'closed', '2026-01-01T00:00:00Z'), pull(51, 'closed')];
    expect(await client.pullRequestFrom(input)).toMatchObject({ number: 52, state: 'merged' });
    pulls = [pull(51, 'closed')];
    expect(await client.pullRequestFrom(input)).toMatchObject({ number: 51, state: 'closed' });
    pulls = [];
    expect(await client.pullRequestFrom(input)).toBeNull();
  });

  test('closes every pull request still open from a branch, and none open is not an error', async () => {
    let open = [
      { number: 7, html_url: 'https://github.com/ViciApp/vici-app/pull/7' },
      { number: 9, html_url: 'https://github.com/ViciApp/vici-app/pull/9' }
    ];
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/pulls': () => json(open),
      'PATCH /repos/ViciApp/vici-app/pulls/7': () => json({}),
      'PATCH /repos/ViciApp/vici-app/pulls/9': () => json({})
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    await client.closePullRequestsFrom({ ...ref, branch: 'officina/learning-1' });
    const listed = new URLSearchParams(calls[1]!.query);
    expect(listed.get('head')).toBe('ViciApp:officina/learning-1');
    expect(listed.get('state')).toBe('open');
    const closed = calls.filter((call) => call.method === 'PATCH');
    expect(closed.map((call) => [call.url, call.body])).toEqual([
      ['/repos/ViciApp/vici-app/pulls/7', { state: 'closed' }],
      ['/repos/ViciApp/vici-app/pulls/9', { state: 'closed' }]
    ]);

    open = [];
    await client.closePullRequestsFrom({ ...ref, branch: 'officina/learning-1' });
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(2);
  });

  test('closes the pull requests on every page, reading them all before closing any', async () => {
    const pulls = Array.from({ length: 101 }, (_, index) => ({
      number: index + 1,
      html_url: `https://github.com/ViciApp/vici-app/pull/${index + 1}`
    }));
    const routes: Record<string, () => Response> = {
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/pulls': () => {
        const query = new URLSearchParams(calls.at(-1)!.query);
        const page = Number(query.get('page'));
        expect(query.get('per_page')).toBe('100');
        return json(pulls.slice((page - 1) * 100, page * 100));
      }
    };
    for (const pull of pulls)
      routes[`PATCH /repos/ViciApp/vici-app/pulls/${pull.number}`] = () => json({});
    const { fetchImpl, calls } = fakeGitHub(routes);
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    await client.closePullRequestsFrom({ ...ref, branch: 'officina/learning-1' });
    const methods = calls.slice(1).map((call) => call.method);
    expect(methods.slice(0, 2)).toEqual(['GET', 'GET']);
    expect(methods.filter((method) => method === 'PATCH')).toHaveLength(101);
  });

  test('creating a branch again keeps the one the first attempt made, never moving it', async () => {
    const refs = new Map<string, string>();
    let head = 'abc';
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/git/ref/heads/main': () => json({ object: { sha: head } }),
      'POST /repos/ViciApp/vici-app/git/refs': () => {
        const created = calls.at(-1)!.body as { ref: string; sha: string };
        if (refs.has(created.ref)) return json({ message: 'Reference already exists' }, 422);
        refs.set(created.ref, created.sha);
        return json({ ref: created.ref }, 201);
      }
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const input = { ...ref, branch: 'officina/learning-1', from: 'main' };
    await client.createBranch(input);
    head = 'def';
    await client.createBranch(input);
    expect(refs.get('refs/heads/officina/learning-1')).toBe('abc');
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  test('any other refusal to create a branch is still an error', async () => {
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/git/ref/heads/main': () => json({ object: { sha: 'abc' } }),
      'POST /repos/ViciApp/vici-app/git/refs': () => json({ message: 'Invalid request' }, 422)
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const creating = client.createBranch({ ...ref, branch: 'officina/learning-1', from: 'main' });
    await expect(creating).rejects.toThrow('GitHub 422');
  });

  /** A review thread as GitHub lists it: the review that started it and its last comment. */
  const thread = (
    id: string,
    reviewId: number,
    options: { resolved?: boolean; last?: string } = {}
  ) => ({
    id,
    isResolved: options.resolved ?? false,
    comments: { nodes: [{ pullRequestReview: { databaseId: reviewId } }] },
    latest: { nodes: [{ body: options.last ?? 'Typo.' }] }
  });
  const threadsPage = (nodes: unknown[], endCursor: string | null) =>
    json({
      data: {
        repository: {
          pullRequest: {
            reviewThreads: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes }
          }
        }
      }
    });
  const graphqlVariables = (calls: { url: string; body?: unknown }[]) =>
    calls
      .filter((call) => call.url === '/graphql')
      .map((call) => (call.body as { variables: Record<string, unknown> }).variables);

  test('resolves the open threads of the given reviews on every page of a pull request', async () => {
    const answers = [
      threadsPage([thread('T1', 7), thread('T2', 8), thread('T3', 7, { resolved: true })], 'c1'),
      threadsPage([thread('T4', 7)], null),
      json({ data: {} }),
      json({ data: {} })
    ];
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /graphql': () => answers.shift()!
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });

    expect(await client.resolveReviewThreads({ ...ref, pullRequest: 42, reviewIds: [7] })).toBe(2);
    expect(graphqlVariables(calls)).toEqual([
      { owner: 'ViciApp', name: 'vici-app', number: 42, after: null },
      { owner: 'ViciApp', name: 'vici-app', number: 42, after: 'c1' },
      { id: 'T1' },
      { id: 'T4' }
    ]);
  });

  test('answers in the open threads of the given reviews, once even when asked again, and names the reviews it reached', async () => {
    const answer = 'Answer to the review by `copilot`.\n\nFixed the typo.';
    const answers = [
      threadsPage(
        [
          thread('T1', 7),
          thread('T2', 7, { last: answer }),
          thread('T3', 7, { resolved: true }),
          thread('T4', 8)
        ],
        null
      ),
      json({ data: {} })
    ];
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /graphql': () => answers.shift()!
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });

    // Review 9 has no open thread left, so the caller answers it on the conversation.
    const input = { ...ref, pullRequest: 42, reviewIds: [7, 9], body: answer };
    expect(await client.replyToReviewThreads(input)).toEqual([7]);
    expect(graphqlVariables(calls).slice(1)).toEqual([{ id: 'T1', body: answer }]);
  });

  test('a thread GitHub refuses to answer is an error', async () => {
    const answers = [
      threadsPage([thread('T1', 7)], null),
      json({ errors: [{ message: 'Resource not accessible by integration' }] })
    ];
    const { fetchImpl } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'POST /graphql': () => answers.shift()!
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });

    const replying = client.replyToReviewThreads({
      ...ref,
      pullRequest: 42,
      reviewIds: [7],
      body: 'Done.'
    });
    await expect(replying).rejects.toThrow('addPullRequestReviewThreadReply');
  });

  test("reads a review's comments on every page, at the original line when the line is gone", async () => {
    const comments = Array.from({ length: 101 }, (_, index) => ({
      path: `src/${index}.ts`,
      line: index === 100 ? null : index + 1,
      original_line: index === 100 ? 7 : null,
      body: `Comment ${index}`
    }));
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      'GET /repos/ViciApp/vici-app/pulls/42/reviews/7/comments': () => {
        const query = new URLSearchParams(calls.at(-1)!.query);
        expect(query.get('per_page')).toBe('100');
        const page = Number(query.get('page'));
        return json(comments.slice((page - 1) * 100, page * 100));
      }
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });

    const read = await client.reviewComments({ ...ref, pullRequest: 42, reviewId: 7 });
    expect(read).toHaveLength(101);
    expect(read[0]).toEqual({ path: 'src/0.ts', line: 1, body: 'Comment 0' });
    expect(read[100]).toEqual({ path: 'src/100.ts', line: 7, body: 'Comment 100' });
    expect(calls.slice(1).map((call) => new URLSearchParams(call.query).get('page'))).toEqual([
      '1',
      '2'
    ]);
  });
});

describe('write access', () => {
  const ref = { installationId: 99, repo: 'ViciApp/vici-app' };

  test('only write, maintain or admin on the repository count, and someone GitHub does not know has none', async () => {
    const answers: Record<string, string> = {
      admin: 'admin',
      maintainer: 'write',
      writer: 'write',
      triager: 'read',
      reader: 'read',
      member: 'none'
    };
    const { fetchImpl, calls } = fakeGitHub({
      'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
      ...Object.fromEntries(
        Object.entries(answers).map(([login, permission]) => [
          `GET /repos/ViciApp/vici-app/collaborators/${login}/permission`,
          () => json({ permission })
        ])
      )
    });
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const can = async (login: string) => client.canWrite({ ...ref, login });
    expect(await can('admin')).toBe(true);
    expect(await can('maintainer')).toBe(true);
    expect(await can('writer')).toBe(true);
    expect(await can('triager')).toBe(false);
    expect(await can('reader')).toBe(false);
    expect(await can('member')).toBe(false);
    expect(await can('stranger')).toBe(false);
    expect(calls.at(-1)?.authorization).toStartWith('Bearer ghs_');
  });
});

describe('merge when ready', () => {
  const ref = {
    installationId: 99,
    repo: 'ViciApp/vici-app',
    pullRequest: 42,
    expectedHead: 'abc'
  };
  const routes = (graphql: () => Response) => ({
    'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
    'GET /repos/ViciApp/vici-app/pulls/42': () => json({ node_id: 'PR_42', head: { sha: 'abc' } }),
    'POST /graphql': graphql,
    'PUT /repos/ViciApp/vici-app/pulls/42/merge': () => json({ merged: true })
  });

  test('as the App, turns auto-merge on pinned to the verified head', async () => {
    const { fetchImpl, calls } = fakeGitHub(routes(() => json({ data: {} })));
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    expect(await client.mergeWhenReady(ref)).toBe('auto_merge');
    const graphql = calls.find((call) => call.url === '/graphql')!;
    expect(graphql.authorization).toStartWith('Bearer ghs_');
    expect((graphql.body as { variables: unknown }).variables).toEqual({
      id: 'PR_42',
      head: 'abc'
    });
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  test('as the App, merges a pull request already clean with a squash pinned to the head', async () => {
    const clean = () => json({ errors: [{ message: 'Pull request is in clean status' }] });
    const { fetchImpl, calls } = fakeGitHub(routes(clean));
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    expect(await client.mergeWhenReady(ref)).toBe('merged');
    const merge = calls.find((call) => call.method === 'PUT')!;
    expect(merge.authorization).toStartWith('Bearer ghs_');
    expect(merge.body).toEqual({ merge_method: 'squash', sha: 'abc' });
  });

  test('as the App, any other refusal is an error and nothing is merged', async () => {
    const refused = () => json({ errors: [{ message: 'Auto merge is not allowed' }] });
    const { fetchImpl, calls } = fakeGitHub(routes(refused));
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    await expect(client.mergeWhenReady(ref)).rejects.toThrow('Auto merge is not allowed');
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  test('as a person, uses their token for both calls', async () => {
    const clean = () => json({ errors: [{ message: 'Pull request is in clean status' }] });
    const { fetchImpl, calls } = fakeGitHub(routes(clean));
    const asUser = createGitHubAsUser({ fetch: fetchImpl });
    expect(await asUser.mergeWhenReady('gho_person', 'ViciApp/vici-app', 42, 'abc')).toBe('merged');
    expect(calls.map((call) => call.authorization)).toEqual([
      'Bearer gho_person',
      'Bearer gho_person',
      'Bearer gho_person'
    ]);
    expect(calls.at(-1)!.body).toEqual({ merge_method: 'squash', sha: 'abc' });
  });
});

describe('cancel auto-merge', () => {
  const ref = { installationId: 99, repo: 'ViciApp/vici-app', pullRequest: 42 };
  const routes = (graphql: () => Response) => ({
    'POST /app/installations/99/access_tokens': tokenRoute('2099-01-01T00:00:00Z'),
    'GET /repos/ViciApp/vici-app/pulls/42': () => json({ node_id: 'PR_42', head: { sha: 'abc' } }),
    'POST /graphql': graphql
  });

  test('turns auto-merge off on the pull request it reads, by its node id', async () => {
    const { fetchImpl, calls } = fakeGitHub(routes(() => json({ data: {} })));
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    await client.cancelAutoMerge(ref);
    const mutation = calls.find((call) => call.url === '/graphql')!;
    const body = mutation.body as { query: string; variables: unknown };
    expect(body.query).toContain('disablePullRequestAutoMerge');
    expect(body.variables).toEqual({ id: 'PR_42' });
  });

  test('auto-merge already off is the outcome wanted, not an error', async () => {
    const off = () => json({ errors: [{ message: 'Pull request is not in auto merge state' }] });
    const { fetchImpl } = fakeGitHub(routes(off));
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    await expect(client.cancelAutoMerge(ref)).resolves.toBeUndefined();
  });

  test('any other refusal is an error, so the caller retries', async () => {
    const refused = () => json({ errors: [{ message: 'Resource not accessible by integration' }] });
    const { fetchImpl } = fakeGitHub(routes(refused));
    const client = createGitHubClient({ appId: '1', privateKeyPem, fetch: fetchImpl });
    const failure = client.cancelAutoMerge(ref);
    await expect(failure).rejects.toBeInstanceOf(GitHubError);
    await expect(failure).rejects.toThrow('Resource not accessible by integration');
  });
});

describe('GitHub as a person', () => {
  test('lists every page of reviews with the person token, leaving out deleted accounts', async () => {
    const page = (count: number, offset: number) =>
      Array.from({ length: count }, (_, index) => ({
        user:
          index === 0 && offset > 0
            ? null
            : { id: offset + index, login: `reviewer${offset + index}` },
        state: 'APPROVED',
        commit_id: 'abc'
      }));
    let served = 0;
    const { fetchImpl, calls } = fakeGitHub({
      'GET /repos/ViciApp/vici-app/pulls/42/reviews': () =>
        json(served++ === 0 ? page(100, 0) : page(2, 100))
    });
    const asUser = createGitHubAsUser({ fetch: fetchImpl });

    const reviews = await asUser.reviews('gho_person', 'ViciApp/vici-app', 42);
    expect(reviews).toHaveLength(101);
    expect(reviews.at(-1)).toEqual({
      userId: 101,
      login: 'reviewer101',
      state: 'APPROVED',
      commitId: 'abc'
    });
    expect(calls.map((call) => [call.query, call.authorization])).toEqual([
      ['?per_page=100&page=1', 'Bearer gho_person'],
      ['?per_page=100&page=2', 'Bearer gho_person']
    ]);
  });

  test('asks Copilot to review with the person token, and a pending review is not an error', async () => {
    const path = '/repos/ViciApp/vici-app/pulls';
    const { fetchImpl, calls } = fakeGitHub({
      [`POST ${path}/1/copilot-code-review`]: () => json({ node_id: 'R_1', state: 'PENDING' }, 201),
      [`POST ${path}/2/copilot-code-review`]: () =>
        json({ message: 'A Copilot code review request is already pending' }, 409),
      [`POST ${path}/3/copilot-code-review`]: () =>
        json({ message: 'Not eligible', failure_reason: 'ACTOR_NOT_ELIGIBLE' }, 422)
    });
    const asUser = createGitHubAsUser({ fetch: fetchImpl });

    expect(await asUser.requestCopilotReview('ghu_1', 'ViciApp/vici-app', 1)).toBe('requested');
    expect(calls[0]).toEqual({
      method: 'POST',
      url: `${path}/1/copilot-code-review`,
      query: '',
      authorization: 'Bearer ghu_1',
      body: undefined
    });
    expect(await asUser.requestCopilotReview('ghu_1', 'ViciApp/vici-app', 2)).toBe(
      'already_pending'
    );
    const refused = asUser.requestCopilotReview('ghu_1', 'ViciApp/vici-app', 3);
    await expect(refused).rejects.toBeInstanceOf(GitHubError);
    await expect(refused).rejects.toThrow('ACTOR_NOT_ELIGIBLE');
  });
});

describe('GitHub user authorization', () => {
  const TOKEN_PATH = '/login/oauth/access_token';
  const authWith = (answer: () => Response) => {
    const { fetchImpl, calls } = fakeGitHub({ [`POST ${TOKEN_PATH}`]: answer });
    const auth = createGitHubUserAuth({
      clientId: 'Iv1.app',
      clientSecret: 'app-secret',
      redirectUri: 'https://officina.example/auth/github/callback',
      fetch: fetchImpl
    });
    return { auth, calls };
  };

  test('exchanges a code for tokens whose lifetimes count from the answer', async () => {
    const { auth, calls } = authWith(() =>
      json({
        access_token: 'ghu_access',
        expires_in: 28_800,
        refresh_token: 'ghr_refresh',
        refresh_token_expires_in: 15_897_600
      })
    );
    const before = Date.now();
    const tokens = await auth.exchangeCode('the-code');
    const after = Date.now();

    expect(calls[0]!.body).toEqual({
      client_id: 'Iv1.app',
      client_secret: 'app-secret',
      code: 'the-code',
      redirect_uri: 'https://officina.example/auth/github/callback'
    });
    expect(tokens).toMatchObject({ accessToken: 'ghu_access', refreshToken: 'ghr_refresh' });
    const accessAt = tokens.accessExpiresAt!.getTime();
    expect(accessAt).toBeGreaterThanOrEqual(before + 28_800_000);
    expect(accessAt).toBeLessThanOrEqual(after + 28_800_000);
    expect(tokens.refreshExpiresAt!.getTime() - accessAt).toBe((15_897_600 - 28_800) * 1000);
  });

  test('a token GitHub gives without lifetimes never expires and has no refresh token', async () => {
    const { auth } = authWith(() =>
      json({ access_token: 'ghu_forever', expires_in: 0, refresh_token_expires_in: 'soon' })
    );
    expect(await auth.exchangeCode('the-code')).toEqual({
      accessToken: 'ghu_forever',
      accessExpiresAt: null,
      refreshToken: null,
      refreshExpiresAt: null
    });
  });

  test('refreshes with the refresh token grant', async () => {
    const { auth, calls } = authWith(() => json({ access_token: 'ghu_new' }));
    expect((await auth.refresh('ghr_old')).accessToken).toBe('ghu_new');
    expect(calls[0]!.body).toEqual({
      client_id: 'Iv1.app',
      client_secret: 'app-secret',
      grant_type: 'refresh_token',
      refresh_token: 'ghr_old'
    });
  });

  test("an answer with no token is a GitHub error carrying GitHub's reason", async () => {
    // GitHub answers a bad code with 200 and an `error` field, not with an error status.
    const refused = authWith(() => json({ error: 'bad_verification_code' })).auth.exchangeCode('x');
    await expect(refused).rejects.toBeInstanceOf(GitHubError);
    await expect(refused).rejects.toThrow(`GitHub 200 on ${TOKEN_PATH}: bad_verification_code`);

    const failed = authWith(() => json({ access_token: 'ghu_ignored' }, 500)).auth.refresh('ghr');
    await expect(failed).rejects.toThrow(`GitHub 500 on ${TOKEN_PATH}: no token`);
    await expect(failed).rejects.not.toBeInstanceOf(RefreshTokenRefused);
  });

  test('a refresh token GitHub no longer takes is refused as such', async () => {
    const spent = authWith(() => json({ error: 'bad_refresh_token' })).auth.refresh('ghr_spent');
    await expect(spent).rejects.toBeInstanceOf(RefreshTokenRefused);
    await expect(spent).rejects.toThrow(`GitHub 200 on ${TOKEN_PATH}: bad_refresh_token`);
  });

  test('an error page that is not JSON is a GitHub error with its status', async () => {
    const outage = authWith(
      () => new Response('<html>Unicorn!</html>', { status: 502 })
    ).auth.refresh('ghr');
    await expect(outage).rejects.toBeInstanceOf(GitHubError);
    await expect(outage).rejects.toThrow(`GitHub 502 on ${TOKEN_PATH}: not JSON`);

    const empty = authWith(() => new Response('', { status: 200 })).auth.exchangeCode('x');
    await expect(empty).rejects.toThrow(`GitHub 200 on ${TOKEN_PATH}: not JSON`);

    // An array is JSON but not the object GitHub answers with.
    const list = authWith(() => json([])).auth.exchangeCode('x');
    await expect(list).rejects.toThrow(`GitHub 200 on ${TOKEN_PATH}: not JSON`);
  });

  test('a token request carries a deadline, so a GitHub that never answers cannot hold a refresh', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const auth = createGitHubUserAuth({
      clientId: 'Iv1.app',
      clientSecret: 'app-secret',
      redirectUri: 'https://officina.example/auth/github/callback',
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        signals.push(init?.signal);
        return json({ access_token: 'ghu_access' });
      }) as typeof fetch
    });
    await auth.refresh('ghr_refresh');
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);
  });
});
