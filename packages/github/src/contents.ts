import type { AppAuth, RepoRef } from './app-auth';
import { GitHubError } from './http';

const contentsPath = (repo: string, path: string) =>
  `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;

/** The repository's files, read and written one at a time. */
export const createContentCalls = ({ request, installationToken }: AppAuth) => {
  /**
   * A file's text and blob sha at a branch (or a commit), or `null` when no file exists there. A
   * directory or a submodule at that path is not a file, so it reads as missing instead of failing. A
   * symlink to a file of the repository reads as that file, with the link's own sha.
   */
  const readFile = async (
    ref: RepoRef & { readonly path: string; readonly branch: string }
  ): Promise<{ text: string; sha: string } | null> => {
    const token = await installationToken(ref, { contents: 'read' });
    try {
      const file = await request<
        { type?: string; content: string; encoding: string; sha: string } | unknown[]
      >(`${contentsPath(ref.repo, ref.path)}?ref=${encodeURIComponent(ref.branch)}`, { token });
      if (Array.isArray(file) || file.type !== 'file') return null;
      return {
        text: Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8').toString(
          'utf8'
        ),
        sha: file.sha
      };
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  };

  /** A file's text at a branch, or `null` when no file exists there. */
  const fileContent = async (
    ref: RepoRef & { readonly path: string; readonly branch: string }
  ): Promise<string | null> => (await readFile(ref))?.text ?? null;

  /** Commits a new version of one file to a branch; `sha` is the blob being replaced, absent for a new file. */
  const updateFile = async (
    ref: RepoRef & {
      readonly path: string;
      readonly branch: string;
      readonly text: string;
      readonly sha?: string | undefined;
      readonly message: string;
    }
  ): Promise<{ commitSha: string | null; parentSha: string | null }> => {
    const token = await installationToken(ref, { contents: 'write' });
    const written = await request<{
      commit?: { sha?: string; parents?: { sha: string }[] };
    }>(contentsPath(ref.repo, ref.path), {
      method: 'PUT',
      token,
      body: {
        message: ref.message,
        content: Buffer.from(ref.text, 'utf8').toString('base64'),
        sha: ref.sha,
        branch: ref.branch
      }
    });
    return {
      commitSha: written.commit?.sha ?? null,
      parentSha: written.commit?.parents?.[0]?.sha ?? null
    };
  };

  return { readFile, fileContent, updateFile };
};
