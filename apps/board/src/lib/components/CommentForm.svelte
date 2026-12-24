<script lang="ts">
  import { post } from '#lib/api.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import { toasts } from '#lib/state/toasts.svelte.ts';

  interface Props {
    number: number;
    /** What is written so far, held by the drawer: the form goes away with its tab. */
    comment: string;
    sending: boolean;
    /** Reloads the task once the comment is sent. */
    onsent: () => Promise<boolean>;
  }

  let { number, comment = $bindable(), sending = $bindable(), onsent }: Props = $props();

  const sendComment = async (event: SubmitEvent) => {
    event.preventDefault();
    const body = comment.trim();
    if (!body || !session.projectId) return;
    sending = true;
    try {
      await post(`/api/projects/${session.projectId}/tasks/${number}/comments`, { body });
      // The box stays open meanwhile: what was written in it since is not sent yet.
      if (comment.trim() === body) comment = '';
      await onsent();
    } catch (error) {
      toasts.show('error', (error as Error).message);
    } finally {
      sending = false;
    }
  };
</script>

<form class="composer" onsubmit={sendComment}>
  <textarea
    class="field"
    bind:value={comment}
    rows="3"
    placeholder="Add a comment or context."
    onkeydown={(event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey))
        event.currentTarget.form?.requestSubmit();
    }}></textarea>
  <div class="composer-bar">
    <span class="faint">⌘ Enter to send</span>
    <button class="btn primary" disabled={sending || !comment.trim()}>Comment</button>
  </div>
</form>

<style>
  .composer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 18px;
    padding-left: 36px;
  }

  .composer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
  }

  @media (max-width: 720px) {
    .composer {
      padding-left: 0;
    }
  }
</style>
