import { get, post } from '#lib/api.ts';
import { coalesce, LIVE_BURST_MS } from '#lib/coalesce.ts';
import { latestOnly } from '#lib/latest.ts';
import { refreshesBoard, refreshesProject } from '#lib/live-events.ts';
import { isActive } from '#lib/runs.ts';
import type { AgentRoleInfo, Card, Learning, MemberActivity, Notice, Run } from '#lib/types.ts';
import { live } from './live.svelte';
import { session } from './session.svelte';
import { toasts } from './toasts.svelte';

class Board {
  tasks = $state<Card[]>([]);
  runs = $state<Run[]>([]);
  agents = $state<AgentRoleInfo[]>([]);
  /** What the runs listed cost in all, as the API added it up. */
  runsCostCents = $state(0);
  roleLabels = $state<Record<string, string>>({});
  learnings = $state<Learning[]>([]);
  members = $state<MemberActivity[]>([]);
  notices = $state<Notice[]>([]);
  loaded = $state(false);
  /** Why the last load failed; cleared by the next one that succeeds. */
  error = $state<string | null>(null);
  #projectId: string | null = null;
  #unsubscribe: (() => void) | null = null;
  // Refreshes can overlap; only the latest one may set what the board shows.
  #latest = latestOnly();

  waitingOnMe = $derived(this.tasks.filter((task) => task.waitingOn.me));
  proposedLearnings = $derived(this.learnings.filter((item) => item.status === 'proposed'));
  running = $derived(this.runs.filter(isActive));

  #refreshSoon = coalesce(() => this.refresh(), LIVE_BURST_MS);

  /** The member who changed may be the one signed in, whose rights say what a refresh asks for. */
  #refreshWithSessionSoon = coalesce(async () => {
    await session.load().catch((error: Error) => toasts.show('error', error.message));
    await this.refresh();
  }, LIVE_BURST_MS);

  start(projectId: string) {
    if (this.#projectId === projectId) return;
    this.#projectId = projectId;
    this.tasks = [];
    this.runs = [];
    this.agents = [];
    this.runsCostCents = 0;
    this.roleLabels = {};
    this.learnings = [];
    this.members = [];
    this.notices = [];
    this.loaded = false;
    this.error = null;
    this.#unsubscribe?.();
    this.#unsubscribe = live.subscribe((event) => {
      if (refreshesProject(event, this.#projectId)) this.#refreshWithSessionSoon();
      else if (refreshesBoard(event, this.#projectId)) this.#refreshSoon();
    });
    void this.refresh();
  }

  /** Loads what the board shows; says whether this load landed, rather than failed or was outrun. */
  async refresh(): Promise<boolean> {
    const projectId = this.#projectId;
    if (!projectId) return false;
    const newer = this.#latest();
    const stale = () => newer() || projectId !== this.#projectId;
    // Runs, learnings and members are for maintainers and owners; the API refuses them to anyone else.
    const technical = session.technical;
    try {
      const [board, runs, learnings, members, notices] = await Promise.all([
        get<{ tasks: Card[]; roleLabels: Record<string, string> }>(
          `/api/projects/${projectId}/board`
        ),
        technical
          ? get<{ runs: Run[]; agents: AgentRoleInfo[]; costCents: number }>(
              `/api/projects/${projectId}/runs`
            )
          : { runs: [], agents: [], costCents: 0 },
        technical
          ? get<{ learnings: Learning[] }>(`/api/projects/${projectId}/learnings`)
          : { learnings: [] },
        technical
          ? get<{ members: MemberActivity[] }>(`/api/projects/${projectId}/members`)
          : { members: [] },
        get<{ notifications: Notice[] }>(`/api/projects/${projectId}/notifications`)
      ]);
      if (stale()) return false;
      this.tasks = board.tasks;
      this.roleLabels = board.roleLabels;
      this.runs = runs.runs;
      this.agents = runs.agents;
      this.runsCostCents = runs.costCents;
      this.learnings = learnings.learnings;
      this.members = members.members;
      this.notices = notices.notifications;
      this.error = null;
      this.loaded = true;
      return true;
    } catch (error) {
      if (stale()) return false;
      // An expired session sends the person to sign in; anything else is shown with a retry.
      if (!session.expired(error)) this.error = (error as Error).message;
      return false;
    }
  }

  /** Marks a notification read; it leaves the Inbox at once. */
  async dismiss(id: string) {
    await post(`/api/notifications/${id}/read`);
    this.notices = this.notices.filter((notice) => notice.id !== id);
    // A refresh already under way may have read it as unread: this newer one replaces that.
    await this.refresh();
  }

  /** An agent role's name as the API gives it, or the role itself until the board has loaded. */
  roleLabel(role: string): string {
    return this.roleLabels[role] ?? role;
  }

  get projectId() {
    return this.#projectId ?? session.projectId;
  }
}

export const board = new Board();
