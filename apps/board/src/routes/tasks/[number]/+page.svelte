<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import BoardView from '#lib/components/BoardView.svelte';
  import Modal from '#lib/components/Modal.svelte';
  import TaskDrawer from '#lib/components/TaskDrawer.svelte';
  import { session } from '#lib/state/session.svelte.ts';

  const number = $derived(Number(page.params.number));

  // Task numbers are per project: a link from outside the board (the Claude connector) names the
  // project, and the drawer waits until that project is the selected one. A project the member is
  // not in is said so: its number would open an unrelated task of the selected one.
  const wanted = $derived(page.url.searchParams.get('project') || null);
  const theirs = $derived(
    wanted === null || session.me?.projects.some((project) => project.id === wanted)
  );

  $effect(() => {
    if (wanted && theirs && wanted !== session.projectId) session.selectProject(wanted);
  });

  const toBoard = () => void goto('/', { reset: false });
</script>

<BoardView />
{#if theirs}
  {#key `${session.projectId}:${number}`}
    {#if !wanted || wanted === session.projectId}
      <TaskDrawer {number} />
    {/if}
  {/key}
{:else}
  <Modal title="Task {number}" onclose={toBoard}>
    This task belongs to a project you are not in. Ask an owner to add you to it.
    {#snippet footer(close)}
      <button class="btn primary" onclick={close}>Back to the board</button>
    {/snippet}
  </Modal>
{/if}
