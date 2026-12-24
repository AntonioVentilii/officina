<script lang="ts">
  import { look, pickLook } from '#lib/state/look.svelte.ts';
  import Logo from './Logo.svelte';
</script>

<!-- On a computer every look is a tile (LookPicker); on a phone this one button steps to the next
     look, as the theme button steps through the themes. -->
<button
  class="btn ghost icon sm next-look"
  disabled={look.switching}
  onclick={(event) => pickLook(look.next.id, event)}
  title="Look: {look.option.label}"
  aria-label="Look: {look.option.label}. Switch to {look.next.label}"
>
  <Logo size={16} />
</button>

<style>
  /* The phone's look button; on a computer the tiles take its place. */
  .next-look {
    display: none;
  }

  @media (max-width: 720px) {
    .next-look {
      display: inline-flex;
    }
  }
</style>
