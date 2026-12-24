import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { parseWebhookEvent, verifyWebhookSignature } from '../src';

describe('webhook signatures', () => {
  // The example published in GitHub's "Validating webhook deliveries" documentation.
  const secret = "It's a Secret to Everybody";
  const body = 'Hello, World!';
  const signature = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';

  test('accepts the documented example', () => {
    expect(verifyWebhookSignature(secret, body, signature)).toBe(true);
  });

  test('rejects a tampered body, a wrong secret, a missing or malformed header', () => {
    expect(verifyWebhookSignature(secret, 'Hello, World?', signature)).toBe(false);
    expect(verifyWebhookSignature('other', body, signature)).toBe(false);
    expect(verifyWebhookSignature(secret, body, null)).toBe(false);
    expect(verifyWebhookSignature(secret, body, signature.replace('sha256=', 'sha1='))).toBe(false);
    expect(verifyWebhookSignature(secret, body, 'sha256=00')).toBe(false);
    // Not even a body signed with it: an empty secret verifies nothing.
    const unsigned = `sha256=${createHmac('sha256', '').update(body).digest('hex')}`;
    expect(verifyWebhookSignature('', body, unsigned)).toBe(false);
  });
});

describe('webhook events', () => {
  const repository = { full_name: 'ViciApp/vici-app' };

  test('a delivery that names less than it takes to act on asks for nothing', () => {
    const bot = { login: 'copilot[bot]', type: 'Bot' };
    const pull = { merged: true, number: 42 };
    const review = { id: 1, state: 'commented', commit_id: 'abc', user: bot };
    const comment = { id: 1, body: 'Rename it.', user: bot };
    const suite = { conclusion: 'failure', head_sha: 'abc', head_branch: 'officina/task-1' };
    const status = { sha: 'abc', state: 'failure', context: 'lint' };
    // Each is acted on when whole, and by none of its parts.
    const cases: [event: string, whole: object, partly: object[]][] = [
      [
        'pull_request',
        { action: 'closed', pull_request: pull },
        [{ action: 'closed' }, { action: 'closed', pull_request: { merged: true } }]
      ],
      [
        'pull_request_review',
        { action: 'submitted', review, pull_request: { number: 42 } },
        [
          { action: 'submitted', pull_request: { number: 42 } },
          { action: 'submitted', review },
          ...['id', 'commit_id', 'user', 'state'].map((field) => ({
            action: 'submitted',
            review: { ...review, [field]: undefined },
            pull_request: { number: 42 }
          })),
          {
            action: 'submitted',
            review: { ...review, user: { type: 'Bot' } },
            pull_request: { number: 42 }
          }
        ]
      ],
      [
        'issue_comment',
        { action: 'created', issue: { number: 42, pull_request: {} }, comment },
        [
          { action: 'created', issue: { number: 42, pull_request: {} } },
          { action: 'created', issue: { number: 42 }, comment },
          ...[
            { ...comment, id: undefined },
            { ...comment, user: { type: 'Bot' } }
          ].map((part) => ({
            action: 'created',
            issue: { number: 42, pull_request: {} },
            comment: part
          }))
        ]
      ],
      [
        'check_suite',
        { action: 'completed', check_suite: suite },
        [
          { action: 'requested', check_suite: suite },
          { action: 'completed' },
          { action: 'completed', check_suite: { ...suite, head_sha: undefined } },
          { action: 'completed', check_suite: { ...suite, head_branch: null } },
          { action: 'completed', check_suite: { ...suite, conclusion: null } }
        ]
      ],
      [
        'status',
        status,
        [
          { ...status, sha: undefined },
          { ...status, state: undefined }
        ]
      ]
    ];
    for (const [event, whole, partly] of cases) {
      expect(parseWebhookEvent(event, { ...whole, repository })).not.toBeNull();
      expect(parseWebhookEvent(event, whole)).toBeNull();
      for (const part of partly)
        expect([event, part, parseWebhookEvent(event, { ...part, repository })]).toEqual([
          event,
          part,
          null
        ]);
    }
    for (const payload of [null, undefined, 'push', 7])
      expect(parseWebhookEvent('push', payload)).toBeNull();
  });

  test('a merged pull request says who merged it and when', () => {
    expect(
      parseWebhookEvent('pull_request', {
        action: 'closed',
        pull_request: {
          merged: true,
          number: 42,
          merged_by: { login: 'octo-owner' },
          merged_at: '2026-11-20T12:35:07Z'
        },
        repository
      })
    ).toEqual({
      kind: 'pull_request_merged',
      repo: 'ViciApp/vici-app',
      prNumber: 42,
      by: 'octo-owner',
      at: '2026-11-20T12:35:07Z'
    });
  });

  test('a merged pull request whose merger and time GitHub left out names nobody', () => {
    expect(
      parseWebhookEvent('pull_request', {
        action: 'closed',
        pull_request: { merged: true, number: 42, merged_by: null },
        repository
      })
    ).toEqual({
      kind: 'pull_request_merged',
      repo: 'ViciApp/vici-app',
      prNumber: 42,
      by: null,
      at: null
    });
  });

  test('a pull request closed without a merge is told apart from a merged one', () => {
    expect(
      parseWebhookEvent('pull_request', {
        action: 'closed',
        pull_request: { merged: false, number: 42 },
        repository
      })
    ).toEqual({ kind: 'pull_request_closed', repo: 'ViciApp/vici-app', prNumber: 42 });
    expect(
      parseWebhookEvent('pull_request', {
        action: 'reopened',
        pull_request: { merged: false, number: 42 },
        repository
      })
    ).toBeNull();
  });

  test('a branch push lists the changed paths once', () => {
    expect(
      parseWebhookEvent('push', {
        ref: 'refs/heads/main',
        commits: [
          { added: ['a.ts'], modified: ['.github/officina.yml'], removed: [] },
          { modified: ['.github/officina.yml'] }
        ],
        repository
      })
    ).toEqual({
      kind: 'push',
      repo: 'ViciApp/vici-app',
      branch: 'main',
      changedPaths: ['a.ts', '.github/officina.yml']
    });
  });

  const ownPullRequest = {
    number: 7,
    head: { repo: { id: 1 } },
    base: { repo: { id: 1 } }
  };
  const failedSuite = (extra: Record<string, unknown>) => ({
    action: 'completed',
    check_suite: {
      conclusion: 'failure',
      head_sha: 'abc',
      head_branch: 'officina/task-3',
      app: { name: 'GitHub Actions' },
      pull_requests: [],
      ...extra
    },
    repository
  });

  test('a failed check suite names the commit and the branch it ran on, with or without a pull request', () => {
    for (const pull_requests of [[ownPullRequest], []])
      expect(parseWebhookEvent('check_suite', failedSuite({ pull_requests }))).toEqual({
        kind: 'checks_failed',
        repo: 'ViciApp/vici-app',
        headSha: 'abc',
        branch: 'officina/task-3',
        details: 'GitHub Actions: failure'
      });
  });

  test("a check suite that ran for a fork's pull request is ignored, whatever its branch is called", () => {
    expect(parseWebhookEvent('check_suite', failedSuite({ head_branch: null }))).toBeNull();
    const fromFork = { number: 8, head: { repo: { id: 2 } }, base: { repo: { id: 1 } } };
    expect(parseWebhookEvent('check_suite', failedSuite({ pull_requests: [fromFork] }))).toBeNull();
  });

  test('a check suite waiting for someone to approve its run has not failed', () => {
    expect(
      parseWebhookEvent('check_suite', failedSuite({ conclusion: 'action_required' }))
    ).toBeNull();
    expect(
      parseWebhookEvent('check_suite', failedSuite({ conclusion: 'timed_out' }))
    ).toMatchObject({ details: 'GitHub Actions: timed_out' });
  });

  test('a failed or errored commit status, with what it says and where to look', () => {
    const status = (state: string, extra: Record<string, unknown> = {}) => ({
      sha: 'abc',
      state,
      context: 'vercel',
      repository,
      ...extra
    });
    expect(
      parseWebhookEvent(
        'status',
        status('failure', { description: 'Build failed', target_url: 'https://ci.example/1' })
      )
    ).toEqual({
      kind: 'checks_failed',
      repo: 'ViciApp/vici-app',
      headSha: 'abc',
      branch: null,
      details: 'vercel: failure (Build failed) https://ci.example/1'
    });
    expect(parseWebhookEvent('status', status('error'))).toMatchObject({
      details: 'vercel: error'
    });
    expect(parseWebhookEvent('status', status('pending'))).toBeNull();
    expect(parseWebhookEvent('status', status('success'))).toBeNull();
  });

  test("a bot's comment on a pull request, and nobody else's", () => {
    const comment = (type: string, extra: Record<string, unknown> = {}) => ({
      action: 'created',
      issue: { number: 7, pull_request: { url: 'https://api.github.com/repos/x/pulls/7' } },
      comment: {
        id: 31,
        body: 'Two problems found.',
        updated_at: '2026-11-14T10:00:00Z',
        user: { login: 'coderabbitai[bot]', type }
      },
      repository,
      ...extra
    });
    expect(parseWebhookEvent('issue_comment', comment('Bot'))).toEqual({
      kind: 'pull_request_commented',
      repo: 'ViciApp/vici-app',
      prNumber: 7,
      commentId: 31,
      by: 'coderabbitai[bot]',
      body: 'Two problems found.',
      updatedAt: '2026-11-14T10:00:00Z'
    });
    expect(parseWebhookEvent('issue_comment', comment('User'))).toBeNull();
    // A bot editing its placeholder as it works: the edit is read like a new comment.
    expect(parseWebhookEvent('issue_comment', comment('Bot', { action: 'edited' }))).toMatchObject({
      kind: 'pull_request_commented',
      commentId: 31
    });
    expect(parseWebhookEvent('issue_comment', comment('Bot', { action: 'deleted' }))).toBeNull();
    // A comment on an issue, not a pull request.
    expect(parseWebhookEvent('issue_comment', comment('Bot', { issue: { number: 7 } }))).toBeNull();
  });

  test('a submitted review that may want changes, with who left it', () => {
    const review = (state: string, type = 'Bot', association = 'NONE') => ({
      action: 'submitted',
      review: {
        id: 11,
        state,
        body: 'Pull request overview',
        commit_id: 'abc',
        author_association: association,
        user: { login: 'copilot-pull-request-reviewer[bot]', type }
      },
      pull_request: { number: 7 },
      repository
    });
    expect(parseWebhookEvent('pull_request_review', review('commented'))).toEqual({
      kind: 'pull_request_reviewed',
      repo: 'ViciApp/vici-app',
      prNumber: 7,
      reviewId: 11,
      commitId: 'abc',
      by: 'copilot-pull-request-reviewer[bot]',
      bot: true,
      state: 'commented',
      body: 'Pull request overview'
    });
    expect(
      parseWebhookEvent('pull_request_review', review('changes_requested', 'User', 'COLLABORATOR'))
    ).toMatchObject({ bot: false, state: 'changes_requested' });
    // A stranger's review on a public repository must not become the builder's brief.
    for (const association of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', undefined])
      expect(
        parseWebhookEvent('pull_request_review', review('changes_requested', 'User', association))
      ).toBeNull();
    expect(parseWebhookEvent('pull_request_review', review('approved'))).toBeNull();
    expect(
      parseWebhookEvent('pull_request_review', { ...review('commented'), action: 'dismissed' })
    ).toBeNull();
  });

  test('successful, neutral or commit-less check suites and unknown events are ignored', () => {
    const suite = (conclusion: string, head_sha: string | null = 'abc') => ({
      action: 'completed',
      check_suite: { conclusion, head_sha },
      repository
    });
    expect(parseWebhookEvent('check_suite', suite('success'))).toBeNull();
    expect(parseWebhookEvent('check_suite', suite('neutral'))).toBeNull();
    expect(parseWebhookEvent('check_suite', suite('failure', null))).toBeNull();
    expect(parseWebhookEvent('push', { ref: 'refs/tags/v1', repository })).toBeNull();
    expect(parseWebhookEvent('pull_request', 'not an object')).toBeNull();
  });
});
