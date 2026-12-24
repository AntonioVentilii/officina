<script lang="ts">
  import {
    BookOpen,
    Bot,
    GraduationCap,
    Inbox,
    PlugZap,
    SquareKanban,
    Users
  } from '@lucide/svelte';
  import { page } from '$app/state';
  import { board } from '#lib/state/board.svelte.ts';
  import { guide } from '#lib/state/guide.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';

  const path = $derived(page.url.pathname);
  const onBoard = $derived(path === '/' || path.startsWith('/tasks'));
  // Assistive technology hears which link is the current page; the style reads the same attribute.
  const current = (here: boolean) => (here ? 'page' : undefined);

  const inboxCount = $derived(board.waitingOnMe.length + board.notices.length);
</script>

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

<style>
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

  :global([data-look='tecnica']) .nav {
    padding: 8px 0;
  }

  :global([data-look='tecnica']) .nav a,
  :global([data-look='tecnica']) .nav button {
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

  /* On phones the sidebar is a tab bar and these are its tabs: the rules that size them also name
     Tecnica's, which would otherwise outrank them. */
  @media (max-width: 720px) {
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
    :global([data-look='tecnica']) .nav a,
    :global([data-look='tecnica']) .nav button {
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
    :global([data-look='tecnica']) .nav a,
    :global([data-look='tecnica']) .nav button {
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
  }
</style>
