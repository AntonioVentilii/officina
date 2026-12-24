import {
  ACTIVITY_PAGE,
  activityPeriod,
  activitySince,
  type ActivityItem,
  type RefActivityLog
} from './activity';
import type { AppAuth, RepoRef } from './app-auth';
import { GitHubError } from './http';

export interface RefSnapshot {
  /** Branch name to the sha it points at. */
  readonly branches: Readonly<Record<string, string>>;
  /** Tag name to the sha it points at. */
  readonly tags: Readonly<Record<string, string>>;
}

/** GitHub's answer for a sha it does not hold as the kind of object asked for. */
const isUnknownObject = (error: unknown): boolean =>
  error instanceof GitHubError && (error.status === 404 || error.status === 422);

/** The repository's branches and tags: where they point, who moved them, and a new branch. */
export const createRefCalls = ({ now, request, installationToken }: AppAuth) => {
  const defaultBranch = async (ref: RepoRef): Promise<string> => {
    const token = await installationToken(ref, { contents: 'read' });
    return (await request<{ default_branch: string }>(`/repos/${ref.repo}`, { token }))
      .default_branch;
  };

  /**
   * Every ref under a prefix (`heads`, `tags`), by name. One request: GitHub does not page this
   * endpoint and answers with the whole list whatever `page` says, so asking for the next page of a
   * repository with 100 refs or more never ends.
   */
  const matchingRefs = async (
    ref: RepoRef,
    token: string,
    prefix: string
  ): Promise<Record<string, string>> => {
    const refs = await request<{ ref: string; object: { sha: string } }[]>(
      `/repos/${ref.repo}/git/matching-refs/${prefix}`,
      { token }
    );
    return Object.fromEntries(
      refs.map((each) => [each.ref.slice(`refs/${prefix}/`.length), each.object.sha])
    );
  };

  /**
   * The refs a builder's token could rewrite: every branch and every tag. Taken before and after a
   * build run, so a push anywhere but the task's own branch is caught.
   */
  const refSnapshot = async (ref: RepoRef): Promise<RefSnapshot> => {
    const token = await installationToken(ref, { contents: 'read' });
    return {
      branches: await matchingRefs(ref, token, 'heads'),
      tags: await matchingRefs(ref, token, 'tags')
    };
  };

  /**
   * Who changed one branch (`refName` is `refs/heads/<name>`) at or after `since`, from the
   * repository's activity, which names the account behind each push, creation and deletion.
   */
  const refActivity = async (
    ref: RepoRef & { readonly refName: string; readonly since: Date }
  ): Promise<RefActivityLog> => {
    const token = await installationToken(ref, { contents: 'read' });
    const query = new URLSearchParams({
      ref: ref.refName,
      time_period: activityPeriod(ref.since, now()),
      per_page: String(ACTIVITY_PAGE)
    });
    const items = await request<ActivityItem[]>(`/repos/${ref.repo}/activity?${query}`, { token });
    return activitySince(items, ref.since);
  };

  /**
   * Whether `base` moving from `since` to `sha` is a pull request merged on top of it. Such a move
   * went through the branch rules, unlike a push made with a builder's token. The new head must
   * descend from the old one: an older merge commit would be a rewrite back in history.
   */
  const isPullRequestMerge = async (
    ref: RepoRef & { readonly sha: string; readonly base: string; readonly since: string }
  ): Promise<boolean> => {
    const token = await installationToken(ref, { contents: 'read', pull_requests: 'read' });
    const comparison = await request<{ status: string }>(
      `/repos/${ref.repo}/compare/${ref.since}...${ref.sha}`,
      { token }
    );
    if (comparison.status !== 'ahead') return false;
    const pulls = await request<
      { merged_at: string | null; merge_commit_sha: string | null; base: { ref: string } }[]
    >(`/repos/${ref.repo}/commits/${ref.sha}/pulls`, { token });
    return pulls.some(
      (pull) =>
        pull.merged_at !== null && pull.merge_commit_sha === ref.sha && pull.base.ref === ref.base
    );
  };

  /** What an annotated tag's own object points at, or `null` when the sha is not such an object. */
  const taggedBy = async (ref: RepoRef & { readonly sha: string }): Promise<string | null> => {
    const token = await installationToken(ref, { contents: 'read' });
    try {
      const tag = await request<{ object: { sha: string } }>(
        `/repos/${ref.repo}/git/tags/${ref.sha}`,
        { token }
      );
      return tag.object.sha;
    } catch (error) {
      if (isUnknownObject(error)) return null;
      throw error;
    }
  };

  /**
   * Whether a commit is already on a branch: the branch is that commit or descends from it. An
   * annotated tag's sha names its own object, which GitHub's compare does not know, so it counts as
   * the commit it points at. Any other sha GitHub does not know as a commit counts as not on it.
   */
  const isOnBranch = async (
    ref: RepoRef & { readonly sha: string; readonly branch: string }
  ): Promise<boolean> => {
    const token = await installationToken(ref, { contents: 'read' });
    try {
      const comparison = await request<{ status: string }>(
        `/repos/${ref.repo}/compare/${ref.sha}...${encodeURIComponent(ref.branch)}`,
        { token }
      );
      return comparison.status === 'identical' || comparison.status === 'ahead';
    } catch (error) {
      if (!isUnknownObject(error)) throw error;
    }
    const tagged = await taggedBy(ref);
    return tagged !== null && isOnBranch({ ...ref, sha: tagged });
  };

  /**
   * Creates a branch at the current head of another one. A branch an earlier attempt left is kept as
   * it is, never moved, so a retry cannot undo what was written on it since.
   */
  const createBranch = async (
    ref: RepoRef & { readonly branch: string; readonly from: string }
  ): Promise<void> => {
    const token = await installationToken(ref, { contents: 'write' });
    const head = await request<{ object: { sha: string } }>(
      `/repos/${ref.repo}/git/ref/heads/${encodeURIComponent(ref.from)}`,
      { token }
    );
    try {
      await request(`/repos/${ref.repo}/git/refs`, {
        method: 'POST',
        token,
        body: { ref: `refs/heads/${ref.branch}`, sha: head.object.sha }
      });
    } catch (error) {
      const exists =
        error instanceof GitHubError &&
        error.status === 422 &&
        error.message.includes('Reference already exists');
      if (!exists) throw error;
    }
  };

  return { defaultBranch, refSnapshot, refActivity, isPullRequestMerge, isOnBranch, createBranch };
};
