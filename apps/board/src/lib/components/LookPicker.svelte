<script lang="ts">
  import { keepFocus } from '#lib/keep-focus.ts';
  import { LOOKS, look, pickLook } from '#lib/state/look.svelte.ts';
  import Logo from './Logo.svelte';
</script>

<div class="looks" role="group" aria-label="Look" {@attach keepFocus}>
  {#each LOOKS as item (item.id)}
    <button
      class="tile"
      class:on={look.current === item.id}
      aria-pressed={look.current === item.id}
      aria-label={item.label}
      title={item.label}
      disabled={look.switching}
      onclick={(event) => pickLook(item.id, event)}
    >
      <Logo look={item.id} size={20} />
    </button>
  {/each}
  <span class="looks-name">{look.option.label}</span>
</div>

<style>
  /* Each look as its logo, the chosen one ringed and named, on one row within the sidebar's padding.
     The row is named "Look" for assistive technology only: a visible label beside the longest name,
     Modernista, would not fit. */
  .looks {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 24px;
  }

  .tile {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    background: none;
    opacity: 0.7;
    transition: opacity 0.15s;
  }

  .tile:hover,
  .tile.on {
    opacity: 1;
  }

  .tile.on {
    box-shadow: 0 0 0 2px var(--nav-text);
  }

  /* Locked only while the looks swap: dimming it would show up in the animation itself. */
  .tile:disabled {
    cursor: progress;
  }

  .looks-name {
    flex: none;
    margin-left: 2px;
    font-size: 12.5px;
    color: var(--nav-text);
  }

  :global([data-look='tecnica']) .looks {
    padding: 0 20px;
    font-family: var(--font-num);
    font-size: 11px;
    font-stretch: normal;
  }

  @media (max-width: 720px) {
    .looks {
      display: none;
    }
  }
</style>
