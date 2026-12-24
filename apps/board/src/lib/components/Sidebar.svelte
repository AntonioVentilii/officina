<script lang="ts">
  import { GitMerge } from '@lucide/svelte';
  import { live } from '#lib/state/live.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import Logo from './Logo.svelte';
  import LookPicker from './LookPicker.svelte';
  import SidebarAccount from './SidebarAccount.svelte';
  import SidebarNav from './SidebarNav.svelte';

  interface Props {
    theme: 'system' | 'dark' | 'light';
    oncycletheme: () => void;
  }

  let { theme, oncycletheme }: Props = $props();

  const LIVE_LABELS = { live: 'Live', connecting: 'Reconnecting', offline: 'Offline' } as const;

  // While you change your name the field takes the row, in place of the theme and sign-out buttons;
  // on a phone it takes the whole tab bar, where the name is otherwise hidden.
  let renaming = $state(false);
</script>

<nav class="sidebar" class:renaming aria-label="Main">
  <a class="brand" href="/">
    <Logo />
    <span>Officina</span>
  </a>

  {#if session.me && session.me.projects.length > 1}
    <select
      class="project field"
      value={session.projectId}
      onchange={(event) => session.selectProject(event.currentTarget.value)}
      aria-label="Project"
    >
      {#each session.me.projects as project (project.id)}
        <option value={project.id}>{project.repo}</option>
      {/each}
    </select>
  {:else if session.project}
    <div class="project-name caps" title={session.project.repo}>{session.project.repo}</div>
  {/if}

  <SidebarNav />

  <div class="bottom">
    <div class="live {live.status}" title="Realtime updates">
      <span class="dot"></span>{LIVE_LABELS[live.status]}
    </div>
    {#if session.me?.githubAvailable}
      {#if session.me.github}
        <div class="github" title="Approvals you give here also approve on GitHub as you">
          <GitMerge size={13} />@{session.me.github.login}
          <button
            class="link-button connect"
            disabled={session.changingAccount}
            onclick={() => session.disconnectGitHub()}>Disconnect</button
          >
        </div>
      {:else}
        <button
          class="link-button github connect"
          disabled={session.changingAccount}
          onclick={() => session.connectGitHub()}
        >
          <GitMerge size={13} />Connect GitHub
        </button>
      {/if}
    {/if}
    <LookPicker />
    <SidebarAccount {theme} {oncycletheme} bind:renaming />
  </div>
</nav>

<style>
  .sidebar {
    display: flex;
    flex-direction: column;
    height: 100%;
    padding: 28px 0 16px;
    background: var(--nav-bg);
    color: var(--nav-text);
    border-right: 1px solid var(--nav-rule);
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 24px 26px;
    font-size: 24px;
    font-weight: 800;
    font-stretch: 72%;
    letter-spacing: -0.01em;
    line-height: 1;
  }

  .project {
    width: auto;
    margin: 0 24px 18px;
    height: 32px;
    padding: 0 8px;
    font-size: 12.5px;
    color: var(--nav-text);
    background: transparent;
    border-bottom-color: var(--nav-text-2);
  }

  .project option {
    color: initial;
  }

  /* A field or a button drawn on the sidebar takes its ground and its ink, not the page's: the
     sidebar stays dark in a light theme. */
  .project,
  .sidebar :global(.rename) {
    --text: var(--nav-text);
    --text-2: var(--nav-text-2);
    --rule: var(--nav-text-2);
    --border: var(--nav-text-2);
    --panel: transparent;
    --tint: transparent;
    --hover: color-mix(in srgb, var(--nav-text) 12%, transparent);
  }

  .project-name {
    padding: 0 24px 20px;
    font-size: 12px;
    color: var(--nav-text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bottom {
    margin-top: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-top: 16px;
  }

  .live,
  .github {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 24px;
    font-size: 11.5px;
    font-stretch: 85%;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--nav-text-2);
  }

  .live .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 2px solid var(--nav-text-2);
  }

  .live.live .dot {
    border-color: var(--nav-text);
    background: var(--nav-text);
  }

  .live.connecting .dot {
    animation: signal 1.2s infinite;
  }

  .live.offline {
    color: var(--danger);
  }

  .live.offline .dot {
    border-color: var(--danger);
    background: var(--danger);
  }

  .github {
    text-transform: none;
    letter-spacing: 0.02em;
  }

  /* Connect GitHub is a .github row too: it keeps the sidebar's type, not the row's small capitals. */
  .connect {
    font: inherit;
    color: var(--nav-text);
  }

  /* Tecnica: a light panel ruled off from the board, with a title-block brand row. */
  :global([data-look='tecnica']) .sidebar {
    padding: 0 0 14px;
    border-right-width: 1.5px;
  }

  :global([data-look='tecnica']) .brand {
    gap: 10px;
    padding: 18px 20px;
    border-bottom: 1.5px solid var(--nav-rule);
    font-family: var(--font-display);
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 0.02em;
    text-transform: uppercase;
  }

  :global([data-look='tecnica']) .project-name {
    padding: 12px 20px;
    border-bottom: 1px solid var(--border);
    font-size: 12px;
    text-transform: none;
  }

  :global([data-look='tecnica']) .project {
    margin: 12px 20px;
  }

  :global([data-look='tecnica']) .live,
  :global([data-look='tecnica']) .github {
    padding: 0 20px;
    font-family: var(--font-num);
    font-size: 11px;
    font-stretch: normal;
  }

  /* On phones the sidebar becomes a tab bar along the bottom edge, as narrow as the screen in either
     look: the rules that size it also name Tecnica's, which would otherwise outrank them. */
  @media (max-width: 720px) {
    .sidebar,
    :global([data-look='tecnica']) .sidebar {
      flex-direction: row;
      align-items: center;
      height: auto;
      gap: 4px;
      padding: 4px 8px calc(4px + env(safe-area-inset-bottom));
      border-right: 0;
    }

    .brand,
    .github,
    .project,
    .project-name,
    .live {
      display: none;
    }

    .bottom {
      margin: 0;
      padding: 0;
    }

    /* Changing your name: the field takes the tab bar until it is saved or cancelled. */
    .renaming :global(.nav) {
      display: none;
    }

    .renaming .bottom,
    .renaming :global(.me) {
      flex: 1;
    }

    .renaming :global(.who) {
      display: flex;
    }

    .renaming :global(.role) {
      display: none;
    }
  }
</style>
