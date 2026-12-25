<script lang="ts">
  import {
    BookOpen,
    Bot,
    GitMerge,
    GraduationCap,
    Inbox,
    LogOut,
    Monitor,
    Moon,
    Pencil,
    PlugZap,
    SquareKanban,
    Sun,
    Users
  } from '@lucide/svelte';
  import { page } from '$app/state';
  import { board } from '#lib/state/board.svelte.ts';
  import { guide } from '#lib/state/guide.svelte.ts';
  import { live } from '#lib/state/live.svelte.ts';
  import { LOOKS, look } from '#lib/state/look.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { Look } from '#lib/types.ts';
  import Logo from './Logo.svelte';
  import MemberAvatar from './MemberAvatar.svelte';
  import MemberName from './MemberName.svelte';

  interface Props {
    theme: 'system' | 'dark' | 'light';
    oncycletheme: () => void;
  }

  let { theme, oncycletheme }: Props = $props();

  const path = $derived(page.url.pathname);
  const onBoard = $derived(path === '/' || path.startsWith('/tasks'));
  // Assistive technology hears which link is the current page; the style reads the same attribute.
  const current = (here: boolean) => (here ? 'page' : undefined);

  const inboxCount = $derived(board.waitingOnMe.length + board.notices.length);

  const LIVE_LABELS = { live: 'Live', connecting: 'Reconnecting', offline: 'Offline' } as const;

  // While you change your name the field takes the row, in place of the theme and sign-out buttons;
  // on a phone it takes the whole tab bar, where the name is otherwise hidden.
  let renaming = $state(false);
  let nameEditor = $state<ReturnType<typeof MemberName>>();

  // On a computer every look is a tile; on a phone one button steps to the next look, as the theme
  // button steps through the themes. Either way the new look grows out of what was pressed.
  const chosenIndex = $derived(
    Math.max(
      0,
      LOOKS.findIndex((item) => item.id === look.current)
    )
  );
  const chosen = $derived(LOOKS[chosenIndex] ?? LOOKS[0]);
  const next = $derived(LOOKS[(chosenIndex + 1) % LOOKS.length] ?? LOOKS[0]);

  const pick = (id: Look, event: MouseEvent & { currentTarget: HTMLElement }) => {
    const box = event.currentTarget.getBoundingClientRect();
    look.choose(id, { x: box.left + box.width / 2, y: box.top + box.height / 2 });
  };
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

  <ul class="nav">
    <li>
      <a href="/" aria-current={current(onBoard)}
        ><SquareKanban size={16} /><span class="label">Board</span></a
      >
    </li>
    <li>
      <a href="/inbox" aria-current={current(path === '/inbox')}>
        <Inbox size={16} /><span class="label">Inbox</span>
        {#if inboxCount}<span class="badge num">{inboxCount}</span>{/if}
      </a>
    </li>
    {#if session.technical}
      <li>
        <a href="/agents" aria-current={current(path === '/agents')}>
          <Bot size={16} /><span class="label">Agents</span>
          {#if board.running.length}<span class="running num"
              ><span class="pulse"></span>{board.running.length} at work</span
            >{/if}
        </a>
      </li>
      <li>
        <a href="/learnings" aria-current={current(path === '/learnings')}>
          <GraduationCap size={16} /><span class="label">Learnings</span>
          {#if board.proposedLearnings.length}<span class="badge quiet num"
              >{board.proposedLearnings.length}</span
            >{/if}
        </a>
      </li>
      <li>
        <a href="/members" aria-current={current(path === '/members')}>
          <Users size={16} /><span class="label">Members</span>
        </a>
      </li>
    {/if}
    <li>
      <a href="/connect" aria-current={current(path === '/connect')}>
        <PlugZap size={16} /><span class="label">Connected apps</span>
      </a>
    </li>
    <li>
      <button onclick={() => (guide.open = true)}
        ><BookOpen size={16} /><span class="label">Guide</span></button
      >
    </li>
  </ul>

  <div class="bottom">
    <div class="stream {live.status}" title="Realtime updates">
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
    <div class="looks" role="group" aria-label="Look">
      {#each LOOKS as item (item.id)}
        <button
          class="tile"
          class:on={look.current === item.id}
          aria-pressed={look.current === item.id}
          aria-label={item.label}
          title={item.label}
          disabled={look.switching}
          onclick={(event) => pick(item.id, event)}
        >
          <Logo look={item.id} size={20} />
        </button>
      {/each}
      <span class="looks-name">{chosen.label}</span>
    </div>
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
          <button
            class="btn ghost icon sm rename-me"
            onclick={() => nameEditor?.edit()}
            title="Change your name"
            aria-label="Change your name"
          >
            <Pencil size={14} />
          </button>
          <button
            class="btn ghost icon sm next-look"
            disabled={look.switching}
            onclick={(event) => pick(next.id, event)}
            title="Look: {chosen.label}"
            aria-label="Look: {chosen.label}. Switch to {next.label}"
          >
            <Logo size={16} />
          </button>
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

  .project-name {
    padding: 0 24px 20px;
    font-size: 12px;
    color: var(--nav-text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .nav {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .nav a,
  .nav button {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 11px 24px 11px 20px;
    border-left: 4px solid transparent;
    color: var(--nav-text-2);
    font-size: 15px;
    font-weight: 500;
  }

  .nav button {
    width: 100%;
    border-top: 0;
    border-right: 0;
    border-bottom: 0;
    background: none;
    font: inherit;
    font-size: 15px;
    font-weight: 500;
    cursor: pointer;
  }

  .nav a:hover,
  .nav button:hover {
    color: var(--nav-text);
  }

  .nav a[aria-current='page'] {
    border-left-color: var(--nav-text);
    color: var(--nav-text);
    font-weight: 700;
  }

  .badge {
    margin-left: auto;
    min-width: 22px;
    padding: 0 7px;
    font-size: 13px;
    font-weight: 800;
    line-height: 22px;
    text-align: center;
    background: var(--accent);
    color: var(--accent-text);
  }

  .badge.quiet {
    min-width: 0;
    padding: 0;
    font-weight: 400;
    background: none;
    color: var(--nav-text-2);
  }

  .running {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-left: auto;
    font-size: 13px;
    font-weight: 400;
    color: var(--nav-text-2);
  }

  .pulse {
    width: 8px;
    height: 8px;
    background: var(--nav-text);
    animation: signal 1.2s ease-in-out infinite;
  }

  .bottom {
    margin-top: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-top: 16px;
  }

  .stream,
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

  .stream .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 2px solid var(--nav-text-2);
  }

  .stream.live .dot {
    border-color: var(--nav-text);
    background: var(--nav-text);
  }

  .stream.connecting .dot {
    animation: signal 1.2s infinite;
  }

  .stream.offline {
    color: var(--danger);
  }

  .stream.offline .dot {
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

  /* The phone's look button; on a computer the tiles take its place. */
  .next-look {
    display: none;
  }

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

  .me .btn {
    color: var(--nav-text-2);
  }

  .me .btn:hover:not(:disabled) {
    color: var(--nav-text);
    background: none;
  }

  /* The name carries its own pencil; this one is for phones, where the name is hidden. */
  .rename-me {
    display: none;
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

  :global([data-look='tecnica']) .nav {
    padding: 8px 0;
  }

  :global([data-look='tecnica']) .nav a {
    padding: 10px 20px;
    border: 0;
    border-top: 1px solid transparent;
    border-bottom: 1px solid transparent;
    color: var(--nav-text);
    font-size: 14px;
  }

  :global([data-look='tecnica']) .nav a[aria-current='page'] {
    background: var(--bg);
    border-color: var(--border);
    font-weight: 600;
  }

  :global([data-look='tecnica']) .badge {
    min-width: 0;
    padding: 0 6px;
    font-size: 12px;
    font-weight: 500;
    line-height: 20px;
  }

  :global([data-look='tecnica']) .badge.quiet {
    padding: 0;
    color: var(--nav-text);
  }

  :global([data-look='tecnica']) .running {
    font-family: var(--font-num);
    font-size: 12px;
    color: var(--nav-text);
  }

  :global([data-look='tecnica']) .stream,
  :global([data-look='tecnica']) .github,
  :global([data-look='tecnica']) .looks {
    padding: 0 20px;
    font-family: var(--font-num);
    font-size: 11px;
    font-stretch: normal;
  }

  :global([data-look='tecnica']) .me {
    padding: 14px 12px 0 20px;
    border-top-width: 1.5px;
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
    .looks,
    .github,
    .project,
    .project-name,
    .stream,
    .me :global(.avatar),
    .who {
      display: none;
    }

    .nav,
    :global([data-look='tecnica']) .nav {
      flex: 1;
      flex-direction: row;
      min-width: 0;
      padding: 0;
    }

    /* The tabs share the bar equally, so more of them never push the page wider than the screen. */
    .nav li {
      display: flex;
      flex: 1 1 0;
      min-width: 0;
    }

    .nav a,
    .nav button,
    :global([data-look='tecnica']) .nav a {
      position: relative;
      flex: 1;
      flex-direction: column;
      justify-content: flex-start;
      min-width: 0;
      gap: 2px;
      padding: 6px 2px;
      font-size: 11px;
    }

    .nav a,
    .nav button,
    :global([data-look='tecnica']) .nav a {
      border-left: 0;
      border-top: 3px solid transparent;
    }

    .label {
      max-width: 100%;
      line-height: 1.15;
      text-align: center;
      overflow-wrap: anywhere;
    }

    /* Past four tabs (a maintainer's or an owner's) words no longer fit: the tabs show their icons,
       and the label is still read aloud, hidden as app.css's .sr-only hides text. */
    .nav:has(> li:nth-child(5)) .label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
    }

    .nav a[aria-current='page'],
    :global([data-look='tecnica']) .nav a[aria-current='page'] {
      border-top-color: var(--nav-text);
    }

    /* A tab's count sits on its icon's corner, which stays in place however narrow the tab is. */
    .badge,
    .running {
      position: absolute;
      top: 2px;
      left: calc(50% + 4px);
      margin: 0;
    }

    .badge,
    :global([data-look='tecnica']) .badge {
      min-width: 16px;
      padding: 0 4px;
      font-size: 10px;
      line-height: 16px;
    }

    .running,
    :global([data-look='tecnica']) .running {
      font-size: 0;
    }

    .bottom {
      margin: 0;
      padding: 0;
    }

    .me,
    :global([data-look='tecnica']) .me {
      gap: 0;
      margin: 0;
      padding: 0;
      border: 0;
    }

    .me .rename-me,
    .me .next-look {
      display: inline-flex;
    }

    /* Changing your name: the field takes the tab bar until it is saved or cancelled. */
    .renaming .nav {
      display: none;
    }

    .renaming .bottom,
    .renaming .me {
      flex: 1;
    }

    .renaming .who {
      display: flex;
    }

    .renaming .role {
      display: none;
    }
  }
</style>
