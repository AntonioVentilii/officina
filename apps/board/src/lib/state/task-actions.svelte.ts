import { post } from '#lib/api.ts';
import { session } from '#lib/state/session.svelte.ts';
import { toasts } from '#lib/state/toasts.svelte.ts';
import type { BoardAction, TaskDetail } from '#lib/types.ts';
import { sentNow, taskWork, type SentAction, type TaskAction } from '#lib/working.ts';

/** The actions sent with words the member writes; each keeps its own, and none goes with another. */
const NOTHING_WRITTEN = { answer: '', close_merged: '', changes: '', decline: '', cancel: '' };

/**
 * What a member is doing on one task: what they are writing, and the action this board sent, shown
 * at work until a reload says where the task is. One per open action panel, made while the panel is
 * set up, so its effect ends with it.
 */
export class TaskActions {
  readonly #task: () => TaskDetail;
  /** Reloads the task; says whether the reload landed. */
  readonly #reload: () => Promise<boolean>;

  /** The form open in place of the buttons, if any. */
  mode = $state<'changes' | 'decline' | 'cancel' | null>(null);
  written = $state({ ...NOTHING_WRITTEN });
  /** Whether "Looks good" was pressed over items still open, and waits to be pressed again. */
  confirming = $state(false);

  #sent = $state<SentAction | null>(null);
  /**
   * The task as it stood when the reload after an answer failed to land. That proves nothing about
   * where the task is, so the action stays shown until a later reload replaces the task.
   */
  #heldOver = $state.raw<TaskDetail | null>(null);

  // While an action is at work, here or a hand-in on anyone's board, its status line takes the
  // place of the buttons, so nothing is sent twice.
  work = $derived.by(() => taskWork(this.#task(), this.#sent));
  busy = $derived(this.work !== null);

  constructor(task: () => TaskDetail, reload: () => Promise<boolean>) {
    this.#task = task;
    this.#reload = reload;
    $effect(() => {
      if (!this.#heldOver || this.#task() === this.#heldOver) return;
      this.#heldOver = null;
      this.#sent = null;
    });
    let stage = task().stage;
    $effect(() => {
      if (this.#task().stage === stage) return;
      stage = this.#task().stage;
      this.#leaveStage();
    });
    let question = task().blocked?.question;
    $effect(() => {
      const asked = this.#task().blocked?.question;
      if (!asked || asked === question) return;
      question = asked;
      // Written for another question: it would go along as the answer, or the note, to this one.
      this.written.answer = '';
    });
  }

  /** What was written or confirmed at one stage says nothing at the next; a task cancels at any. */
  #leaveStage() {
    this.confirming = false;
    if (this.mode !== 'cancel') this.mode = null;
    this.written = { ...NOTHING_WRITTEN, cancel: this.written.cancel };
  }

  can(action: BoardAction): boolean {
    return this.#task().actions.includes(action);
  }

  /**
   * Sends one action and shows it at work until a reload lands: only that says whether it went
   * through, so the buttons never come back on a task the server already moved. Says whether the
   * action was taken.
   */
  async send(action: TaskAction, request: () => Promise<string>): Promise<boolean> {
    if (!session.projectId || this.work) return false;
    this.#sent = sentNow(action);
    let taken = false;
    try {
      toasts.show('ok', await request());
      this.mode = null;
      this.written = { ...NOTHING_WRITTEN };
      taken = true;
    } catch (error) {
      toasts.show('error', (error as Error).message);
    } finally {
      if (await this.#reload()) this.#sent = null;
      else this.#heldOver = this.#task();
    }
    return taken;
  }

  act(body: { type: TaskAction } & Record<string, string | number>, done: string) {
    return this.send(body.type, async () => {
      const result = await post<{ stage: string; satisfied?: boolean }>(
        `/api/projects/${session.projectId}/tasks/${this.#task().number}/actions`,
        body
      );
      return result.satisfied === false
        ? 'Approval recorded; more approvals are still needed'
        : done;
    });
  }

  submitAsIs() {
    return this.act({ type: 'submit' }, 'Sent to triage as it is');
  }
}
