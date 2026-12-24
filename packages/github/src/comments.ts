import type { AppAuth, RepoRef } from './app-auth';
import { everyPage } from './http';

/** The App's own comments on an issue or a pull request. */
export const createCommentCalls = (
  { request, installationToken }: AppAuth,
  appBotLogin: () => Promise<string>
) => {
  /** Replaces the text of a comment the App posted. */
  const editComment = async (
    ref: RepoRef & { readonly commentId: number; readonly body: string }
  ): Promise<void> => {
    const token = await installationToken(ref);
    await request(`/repos/${ref.repo}/issues/comments/${ref.commentId}`, {
      method: 'PATCH',
      token,
      body: { body: ref.body }
    });
  };

  /** The App's own comments on an issue or pull request, oldest first. */
  const ownComments = async (
    ref: RepoRef & { readonly issueNumber: number }
  ): Promise<{ id: number; body: string }[]> => {
    const token = await installationToken(ref);
    const login = await appBotLogin();
    const comments = await everyPage((query) =>
      request<{ id: number; body: string; user: { login: string } | null }[]>(
        `/repos/${ref.repo}/issues/${ref.issueNumber}/comments?${query}`,
        { token }
      )
    );
    return comments.filter((comment) => comment.user?.login === login);
  };

  /**
   * Posts a comment on an issue or pull request, and answers its id, to edit it later. Safe to
   * repeat when an earlier attempt landed but was never recorded: the App's comment there that
   * starts with `opening` is the one, brought to this text when it says something else.
   */
  const commentOnIssue = async (
    ref: RepoRef & { readonly issueNumber: number; readonly body: string; readonly opening: string }
  ): Promise<{ id: number }> => {
    const landed = (await ownComments(ref)).find((comment) => comment.body.startsWith(ref.opening));
    if (landed) {
      if (landed.body !== ref.body) await editComment({ ...ref, commentId: landed.id });
      return { id: landed.id };
    }
    const posted = await request<{ id: number }>(
      `/repos/${ref.repo}/issues/${ref.issueNumber}/comments`,
      { method: 'POST', token: await installationToken(ref), body: { body: ref.body } }
    );
    return { id: posted.id };
  };

  return { commentOnIssue, editComment };
};
