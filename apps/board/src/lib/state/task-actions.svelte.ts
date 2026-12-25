import { post } from '#lib/api.ts';
import { session } from '#lib/state/session.svelte.ts';
import { toasts } from '#lib/state/toasts.svelte.ts';
import type { BoardAction, TaskDetail } from '#lib/types.ts';
import { sentNow, taskWork, type SentAction, type TaskAction } from '#lib/working.ts';

/** The actions sent with words the member writes; each keeps its own, and none goes with another. */
const NOTHING_WRITTEN = { answer: '', close_merged: '', changes: '', decline: '', cancel: '' };

/** The hand-in's form: whether it is open, and what is written in each of its fields. */
const NO_HAND_IN = { open: false, title: '', body: '', checked: '' };
export type HandInDraft = typeof NO_HAND_IN;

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
  /** Kept here because a hand-in under way takes its own form off the panel, and it may fail. */
  handIn = $state<HandInDraft>({ ...NO_HAND_IN });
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
    this.handIn = { ...NO_HAND_IN };
  }

  /** What was written for an action goes once it went through; what waits for another one stays. */
  #clear(action: TaskAction) {
    if (this.mode === action) this.mode = null;
    if (action === 'hand_in') this.handIn = { ...NO_HAND_IN };
    if (action in NOTHING_WRITTEN) this.written[action as keyof typeof NOTHING_WRITTEN] = '';
  }

  can(action: BoardAction): boolean {
    return this.#task().actions.includes(action);
  }

  /**
   * Whether the form to cancel is on screen, with the status line of what is at work inside it. It
   * may be open and not drawn: nobody may cancel while a build is handed in.
   */
  get cancelling(): boolean {
    return this.mode === 'cancel' && this.can('cancel');
  }

  /**
   * Sends one action and shows it at work until a reload lands: only that says whether it went
   * through, so the buttons never come back on a task the server already moved.
   */
  async send(action: TaskAction, request: () => Promise<string>): Promise<void> {
    if (!session.projectId || this.work) return;
    this.#sent = sentNow(action);
    try {
      toasts.show('ok', await request());
      this.#clear(action);
    } catch (error) {
      toasts.show('error', (error as Error).message);
    } finally {
      if (await this.#reload()) this.#sent = null;
      else this.#heldOver = this.#task();
    }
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
