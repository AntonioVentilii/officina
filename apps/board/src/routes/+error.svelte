<!-- What stands in a page's place when it could not load, or when there is none at the address. -->
<script lang="ts">
  import { page } from '$app/state';
  import PageTitle from '#lib/components/PageTitle.svelte';

  const missing = $derived(page.status === 404);
</script>

<div class="lost">
  {#if missing}
    <PageTitle name="Not found" />
    <p class="muted">There is no page at this address.</p>
    <a class="btn" href="/">Back to the board</a>
  {:else}
    <PageTitle name="Not loaded" />
    <p class="muted" role="alert">Officina did not answer, so this page could not load.</p>
    <button class="btn" onclick={() => location.reload()}>Try again</button>
  {/if}
</div>

<style>
  .lost {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 14px;
    padding: 28px 32px;
  }

  p {
    margin: 0;
  }
</style>
