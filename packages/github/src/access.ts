import type { AppAuth, RepoRef } from './app-auth';
import { GitHubError } from './http';

/** The repository permissions that let a person push; GitHub reports `maintain` as `write`. */
const WRITE_PERMISSIONS: ReadonlySet<string> = new Set(['admin', 'write']);

/** Who may act on a repository: the App, where it is installed and under which login, and a person. */
export const createAccessCalls = ({ request, appToken, installationToken }: AppAuth) => {
  /** The installation of this app on a repository, authenticated as the app itself. */
  const repoInstallationId = async (repo: string): Promise<number> => {
    const installation = await request<{ id: number }>(`/repos/${repo}/installation`, {
      token: appToken()
    });
    return installation.id;
  };

  let appLogin: Promise<string> | null = null;

  /** The login GitHub shows for what this App does, `<app-slug>[bot]`; read once. */
  const appBotLogin = (): Promise<string> => {
    appLogin ??= request<{ slug: string }>('/app', { token: appToken() }).then(
      (app) => `${app.slug}[bot]`,
      (error: unknown) => {
        appLogin = null;
        throw error;
      }
    );
    return appLogin;
  };

  /**
   * Whether a person may write to the repository. A member of the owning organization or a
   * collaborator may hold no more than read or triage there, and GitHub answers 404 for someone it
   * does not know as a collaborator.
   */
  const canWrite = async (ref: RepoRef & { readonly login: string }): Promise<boolean> => {
    const token = await installationToken(ref);
    try {
      const { permission } = await request<{ permission?: string }>(
        `/repos/${ref.repo}/collaborators/${encodeURIComponent(ref.login)}/permission`,
        { token }
      );
      return WRITE_PERMISSIONS.has(permission ?? '');
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return false;
      throw error;
    }
  };

  return { repoInstallationId, appBotLogin, canWrite };
};
