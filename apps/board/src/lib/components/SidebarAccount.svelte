<script lang="ts">
  import { LogOut, Monitor, Moon, Pencil, Sun } from '@lucide/svelte';
  import { session } from '#lib/state/session.svelte.ts';
  import LookStep from './LookStep.svelte';
  import MemberAvatar from './MemberAvatar.svelte';
  import MemberName from './MemberName.svelte';

  interface Props {
    theme: 'system' | 'dark' | 'light';
    oncycletheme: () => void;
    /** Whether you are changing your name: the field takes the row, in place of its buttons. */
    renaming: boolean;
  }

  let { theme, oncycletheme, renaming = $bindable() }: Props = $props();

  let nameEditor = $state<ReturnType<typeof MemberName>>();
</script>

{#if session.me}
  <div class="me">
    <MemberAvatar name={session.me.member.name} size={26} />
    <div class="who">
      <!-- Everyone may change their own name, whatever their role. -->
      <MemberName
        id={session.me.member.id}
        name={session.me.member.name}
        renamable
        size={14}
        bind:editing={renaming}
        bind:this={nameEditor}
      />
      <span class="role caps">{session.project?.role ?? ''}</span>
    </div>
    {#if !renaming}
      <!-- A name is changed through a project: without one, nothing could save it. -->
      {#if session.projectId}
        <button
          class="btn ghost icon sm rename-me"
          onclick={() => nameEditor?.edit()}
          title="Change your name"
          aria-label="Change your name"
        >
          <Pencil size={14} />
        </button>
      {/if}
      <LookStep />
      <button
        class="btn ghost icon sm"
        onclick={oncycletheme}
        title="Theme: {theme}"
        aria-label="Theme: {theme}"
      >
        {#if theme === 'dark'}<Moon size={14} />{:else if theme === 'light'}<Sun
            size={14}
          />{:else}<Monitor size={14} />{/if}
      </button>
      <button
        class="btn ghost icon sm"
        disabled={session.changingAccount}
        onclick={() => session.signOut()}
        title="Sign out"
        aria-label="Sign out"
      >
        <LogOut size={14} />
      </button>
    {/if}
  </div>
{/if}

<style>
  .me {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 4px;
    padding: 16px 16px 0 24px;
    border-top: 1px solid var(--nav-rule);
  }

  .who {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 2px;
    line-height: 1.2;
  }

  .role {
    font-size: 11px;
    color: var(--nav-text-2);
  }

  /* The row's own buttons, LookStep's among them; the name's editor keeps its own. */
  .me > :global(.btn) {
    color: var(--nav-text-2);
  }

  .me > :global(.btn:hover:not(:disabled)) {
    color: var(--nav-text);
    background: none;
  }

  /* The name carries its own pencil; this one is for phones, where the name is hidden. */
  .rename-me {
    display: none;
  }

  :global([data-look='tecnica']) .me {
    padding: 14px 12px 0 20px;
    border-top-width: 1.5px;
  }

  @media (max-width: 720px) {
    .me :global(.avatar),
    .who {
      display: none;
    }

    .me,
    :global([data-look='tecnica']) .me {
      gap: 0;
      margin: 0;
      padding: 0;
      border: 0;
    }

    .me .rename-me {
      display: inline-flex;
    }
  }
</style>
