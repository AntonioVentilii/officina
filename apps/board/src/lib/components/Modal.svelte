<script lang="ts">
  import { X } from '@lucide/svelte';
  import type { Snippet } from 'svelte';
  import { keepFocus } from '#lib/keep-focus.ts';

  interface Props {
    title: string;
    onclose: () => void;
    children: Snippet;
    /** Its buttons that close the dialog call `close`, so the browser gives the focus back. */
    footer?: Snippet<[close: () => void]>;
  }

  let { title, onclose, children, footer }: Props = $props();

  let dialog: HTMLDialogElement | undefined = $state();

  /** For a button in the dialog's body: a component binds the dialog and calls this. */
  export const close = () => dialog?.close();

  $effect(() => {
    dialog?.showModal();
    // The browser starts from the first control, which is Close: what is typed there goes nowhere,
    // and a space closes the dialog.
    dialog?.querySelector<HTMLElement>('.body :is(input, textarea)')?.focus();
  });
</script>

<dialog
  bind:this={dialog}
  {onclose}
  onclick={(event) => event.target === dialog && dialog?.close()}
  aria-label={title}
>
  <div class="box">
    <header>
      <h2>{title}</h2>
      <button class="btn ghost icon" onclick={close} aria-label="Close"><X size={16} /></button>
    </header>
    <div class="body">{@render children()}</div>
    {#if footer}<footer {@attach keepFocus}>{@render footer(close)}</footer>{/if}
  </div>
</dialog>

<style>
  dialog {
    padding: 0;
    border: 0;
    background: none;
    max-width: min(560px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px);
    width: 100%;
    color: var(--text);
  }

  dialog::backdrop {
    background: var(--backdrop);
  }

  dialog[open] {
    animation: rise 0.22s var(--ease);
  }

  /* Header and footer stay put; a body taller than the screen scrolls between them. */
  .box {
    display: flex;
    flex-direction: column;
    max-height: calc(100dvh - 32px);
    background: var(--panel);
    border-top: 6px solid var(--rule);
  }

  header {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    padding: 22px 16px 14px 24px;
    border-bottom: 1px solid var(--rule);
  }

  h2 {
    margin: 0;
    font-size: 32px;
    font-weight: 800;
    font-stretch: 70%;
    line-height: 0.9;
  }

  .body {
    min-height: 0;
    padding: 20px 24px 22px;
    overflow-y: auto;
  }

  :global([data-look='tecnica']) .box {
    border: 1.5px solid var(--rule);
  }

  :global([data-look='tecnica']) header {
    padding: 16px 12px 12px 20px;
    border-bottom-width: 1.5px;
  }

  :global([data-look='tecnica']) h2 {
    font-family: var(--font-display);
    font-size: 20px;
    font-weight: 700;
    font-stretch: normal;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 14px 24px;
    border-top: 1px solid var(--border);
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px) scale(0.98);
    }
  }
</style>
