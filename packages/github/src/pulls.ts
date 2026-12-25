import type { AppAuth, RepoRef } from './app-auth';
import { failuresOn, isCopilotReviewSuite } from './checks';
import { GitHubError } from './http';
import { mergeWhenReadyWith } from './merge';

/** The `head` filter GitHub lists pull requests by, for one of the repository's own branches. */
const headOf = (ref: RepoRef & { readonly branch: string }) =>
  encodeURIComponent(`${ref.repo.split('/')[0]!}:${ref.branch}`);

/** Pull requests: opened, found, closed, merged, and what failed on their head. */
export const createPullRequestCalls = ({ request, installationToken, graphql }: AppAuth) => {
  /**
   * The pull requests open from one of the repository's own branches, to any base or to one. Every
   * page is read before anything acts on them, so closing some cannot shift the pages still unread.
   */
  const openFromBranch = async (
    ref: RepoRef & { readonly branch: string; readonly base?: string },
    token: string
  ) => {
    const base = ref.base === undefined ? '' : `&base=${encodeURIComponent(ref.base)}`;
    const pulls: { number: number; html_url: string }[] = [];
    for (let page = 1; ; page++) {
      const batch = await request<typeof pulls>(
        `/repos/${ref.repo}/pulls?state=open&head=${headOf(ref)}${base}&per_page=100&page=${page}`,
        { token }
      );
      pulls.push(...batch);
      if (batch.length < 100) break;
    }
    return pulls;
  };

  /** Opens a pull request, or returns the one already open from the same branch to the same base. */
  const openPullRequest = async (
    ref: RepoRef & {
      readonly base: string;
      readonly branch: string;
      readonly title: string;
      readonly body: string;
    }
  ): Promise<{ number: number; url: string }> => {
    const token = await installationToken(ref);
    try {
      const created = await request<{ number: number; html_url: string }>(
        `/repos/${ref.repo}/pulls`,
        {
          method: 'POST',
          token,
          body: { base: ref.base, head: ref.branch, title: ref.title, body: ref.body }
        }
      );
      return { number: created.number, url: created.html_url };
    } catch (error) {
      if (!(error instanceof GitHubError && error.status === 422)) throw error;
      // An earlier attempt may have opened it before failing: that one is the answer.
      const open = await openFromBranch(ref, token);
      if (!open[0]) throw error;
      return { number: open[0].number, url: open[0].html_url };
    }
  };

  /**
   * The pull request from a branch to a base: the one open, else the newest, merged or closed
   * unmerged; null when the branch never had one. GitHub lists the newest first, and a branch
   * Officina opens pull requests from has a handful at most, so the first page holds them.
   */
  const pullRequestFrom = async (
    ref: RepoRef & { readonly branch: string; readonly base: string }
  ): Promise<{ number: number; url: string; state: 'open' | 'merged' | 'closed' } | null> => {
    const pulls = await request<
      { number: number; html_url: string; state: string; merged_at: string | null }[]
    >(
      `/repos/${ref.repo}/pulls?state=all&head=${headOf(ref)}&base=${encodeURIComponent(ref.base)}` +
        '&sort=created&direction=desc&per_page=100',
      { token: await installationToken(ref) }
    );
    const pull = pulls.find((each) => each.state === 'open') ?? pulls[0];
    if (!pull) return null;
    const state = pull.state === 'open' ? 'open' : pull.merged_at === null ? 'closed' : 'merged';
    return { number: pull.number, url: pull.html_url, state };
  };

  /** Closes every pull request still open from a branch; none open is not an error. */
  const closePullRequestsFrom = async (ref: RepoRef & { readonly branch: string }) => {
    const token = await installationToken(ref);
    for (const pull of await openFromBranch(ref, token)) {
      await request(`/repos/${ref.repo}/pulls/${pull.number}`, {
        method: 'PATCH',
        token,
        body: { state: 'closed' }
      });
    }
  };

  /**
   * A pull request as GitHub has it now: open or closed, merged or not (by whom and when), and its
   * head commit.
   */
  const pullRequest = (ref: RepoRef & { readonly pullRequest: number }) =>
    installationToken(ref).then((token) =>
      request<{
        node_id: string;
        state: string;
        merged: boolean;
        merged_by: { login: string } | null;
        merged_at: string | null;
        head: { sha: string };
      }>(`/repos/${ref.repo}/pulls/${ref.pullRequest}`, { token })
    );

  /** What already failed on a commit of a branch (`failuresOn`). */
  const failedChecks = async (ref: RepoRef & { readonly sha: string; readonly branch: string }) => {
    const token = await installationToken(ref);
    return failuresOn((path) => request(path, { token }), ref.repo, ref);
  };

  /** Whether a failed check suite is only a Copilot review that could not run (`isCopilotReviewSuite`). */
  const copilotReviewFailed = async (ref: RepoRef & { readonly suiteId: number | null }) => {
    const token = await installationToken(ref);
    return isCopilotReviewSuite((path) => request(path, { token }), ref.repo, ref.suiteId);
  };

  /**
   * Turns on auto-merge as the app, for a result that needed no person's check, so the branch
   * rules (checks, resolved threads, any required review) still decide when it lands.
   */
  const mergeWhenReady = async (
    ref: RepoRef & { readonly pullRequest: number; readonly expectedHead: string }
  ): Promise<'auto_merge' | 'merged'> =>
    mergeWhenReadyWith(
      {
        graphql: (query, variables) => graphql(ref, query, variables),
        merge: async (body) =>
          request(`/repos/${ref.repo}/pulls/${ref.pullRequest}/merge`, {
            method: 'PUT',
            token: await installationToken(ref),
            body
          })
      },
      (await pullRequest(ref)).node_id,
      ref.expectedHead
    );

  /** Turns auto-merge off, so work sent back to building cannot land before it is checked again. */
  const cancelAutoMerge = async (ref: RepoRef & { readonly pullRequest: number }) => {
    const pr = await pullRequest(ref);
    const response = await graphql(
      ref,
      'mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }',
      { id: pr.node_id }
    );
    const message = response.errors?.map((error) => error.message).join('; ') ?? '';
    // Auto-merge already off is the outcome wanted; anything else must be retried.
    if (message && !/not in auto.?merge|auto.?merge is not enabled|is not enabled/i.test(message)) {
      throw new GitHubError(422, '/graphql disablePullRequestAutoMerge', message);
    }
  };

  return {
    openPullRequest,
    pullRequestFrom,
    closePullRequestsFrom,
    pullRequest,
    failedChecks,
    copilotReviewFailed,
    mergeWhenReady,
    cancelAutoMerge
  };
};
