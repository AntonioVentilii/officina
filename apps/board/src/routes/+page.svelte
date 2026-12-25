<script lang="ts">
  import { afterNavigate } from '$app/navigation';
  import BoardView from '#lib/components/BoardView.svelte';
  import { focusAfterDrawer } from '#lib/drawer.ts';
  import { session } from '#lib/state/session.svelte.ts';

  // The board is drawn again each time a task is left, by its button, by Escape or by the browser's
  // Back, so the focus is found there again, and brings the task's card back into view.
  afterNavigate(({ from }) => {
    if (!from?.params?.number) return;
    // A link to a project the member is not in showed no task: the same number here is another one.
    const project = from.url.searchParams.get('project') || session.projectId;
    const left = project === session.projectId ? Number(from.params.number) : null;
    focusAfterDrawer(document, left)?.focus();
  });
</script>

<BoardView />
