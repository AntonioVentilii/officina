import { ApiError, get, post } from '#lib/api.ts';
import { latestOnly } from '#lib/latest.ts';
import type { Me, Permission, Project } from '#lib/types.ts';
import { toasts } from './toasts.svelte';

const PROJECT_KEY = 'officina.project';

const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows may refuse storage; the choice then lasts for this visit only.
  }
};

class Session {
  me = $state<Me | null>(null);
  status = $state<'loading' | 'signed-out' | 'ready' | 'error'>('loading');
  error = $state<string | null>(null);
  projectId = $state<string | null>(null);

  project = $derived<Project | null>(
    this.me?.projects.find((project) => project.id === this.projectId) ?? null
  );

  /** Whether the member may take an action in the selected project, as the API decided. */
  can(action: Permission): boolean {
    return this.project?.can.includes(action) ?? false;
  }

  /** Who sees costs, commits and agent runs; everyone else sees the essentials. */
  technical = $derived(this.project?.can.includes('see_runs') ?? false);

  /** Nobody is signed in any more, whatever a read still on its way answers. */
  #signedOut() {
    this.#latest();
    this.me = null;
    this.status = 'signed-out';
  }

  /** Sends someone whose session has ended to sign in; says whether that is why the request failed. */
  expired(error: unknown): boolean {
    if (!(error instanceof ApiError && error.status === 401)) return false;
    this.#signedOut();
    return true;
  }

  // A rename reads the session again and so does the event it sends; only the latest may land.
  readonly #latest = latestOnly();

  /** Loads who is signed in. Throws when that fails with someone already shown, whose board stays. */
  async load() {
    const newer = this.#latest();
    try {
      const me = await get<Me>('/api/me');
      if (newer()) return;
      this.me = me;
      // The project on screen first: another tab may have stored its own choice since.
      const preferred = [this.projectId, stored(PROJECT_KEY)].find((id) =>
        me.projects.some((project) => project.id === id)
      );
      this.projectId = preferred ?? me.projects[0]?.id ?? null;
      this.status = 'ready';
    } catch (error) {
      if (newer() || this.expired(error)) return;
      if (this.me) throw error;
      this.status = 'error';
      this.error = (error as Error).message;
    }
  }

  selectProject(id: string) {
    this.projectId = id;
    store(PROJECT_KEY, id);
    // A change to a project's config or to your role in it, made while another was on screen, is only
    // read now.
    this.load().catch((error: Error) => toasts.show('error', error.message));
  }

  /**
   * A change to who is signed in (connecting or disconnecting GitHub, signing out) under way. Every
   * button that starts one, wherever it is drawn, is off meanwhile, so a second click sends nothing.
   */
  changingAccount = $state(false);

  async #changeAccount(change: () => Promise<void>) {
    if (this.changingAccount) return;
    this.changingAccount = true;
    try {
      await change();
    } catch (error) {
      toasts.show('error', (error as Error).message);
    } finally {
      this.changingAccount = false;
    }
  }

  /** Connecting GitHub is a write, so it starts from a request this page sends, never a plain link. */
  connectGitHub() {
    return this.#changeAccount(async () => {
      const { redirect } = await post<{ redirect: string }>('/auth/github/link');
      location.assign(redirect);
    });
  }

  disconnectGitHub() {
    return this.#changeAccount(async () => {
      await post('/auth/github/unlink');
      await this.load();
    });
  }

  signOut() {
    return this.#changeAccount(async () => {
      await post('/auth/sign-out');
      this.#signedOut();
    });
  }
}

export const session = new Session();
