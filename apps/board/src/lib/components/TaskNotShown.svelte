<!-- What the drawer holds in place of a task: that there is none, why it did not load, or a sketch
     of one while it does. -->
<script lang="ts">
  interface Props {
    number: number;
    missing: boolean;
    loadError: string | null;
    onclose: () => void;
    onretry: () => void;
  }

  let { number, missing, loadError, onclose, onretry }: Props = $props();
</script>

{#if missing}
  <div class="missing">
    <p>Task {number} does not exist in this project.</p>
    <button class="btn" onclick={onclose}>Back to the board</button>
  </div>
{:else if loadError}
  <div class="missing" role="alert">
    <p>Task {number} could not load: {loadError}</p>
    <button class="btn" onclick={onretry}>Try again</button>
  </div>
{:else}
  <div class="loading">
    <div class="sk w30"></div>
    <div class="sk w80 tall"></div>
    <div class="sk w100"></div>
  </div>
{/if}

<style>
  .loading,
  .missing {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 14px;
    padding: 28px;
  }

  .sk {
    height: 14px;
    background: var(--tint);
    animation: signal 1.4s ease-in-out infinite;
  }

  .sk.tall {
    height: 32px;
  }

  .w30 {
    width: 30%;
  }

  .w80 {
    width: 80%;
  }

  .w100 {
    width: 100%;
    height: 120px;
  }
</style>
