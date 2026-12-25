<script lang="ts">
  import '../app.css';
  import type { Snippet } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import Guide from '#lib/components/Guide.svelte';
  import NewRequest from '#lib/components/NewRequest.svelte';
  import Sidebar from '#lib/components/Sidebar.svelte';
  import Toasts from '#lib/components/Toasts.svelte';
  import { board } from '#lib/state/board.svelte.ts';
  import { guide } from '#lib/state/guide.svelte.ts';
  import { live } from '#lib/state/live.svelte.ts';
  import { look } from '#lib/state/look.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import { toasts } from '#lib/state/toasts.svelte.ts';

  interface Props {
    children: Snippet;
  }

  let { children }: Props = $props();

  type Theme = 'system' | 'dark' | 'light';
  const THEME_KEY = 'officina.theme';
  const readTheme = (): Theme => {
    try {
      const value = localStorage.getItem(THEME_KEY);
      return value === 'dark' || value === 'light' ? value : 'system';
    } catch {
      return 'system';
    }
  };
  let theme = $state<Theme>(readTheme());

  $effect(() => {
    const root = document.documentElement;
    if (theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // The theme then lasts for this visit only.
    }
  });

  $effect(() => {
    document.documentElement.dataset.look = look.current;
  });

  // The browser's own bar takes the page's colour, whatever look and theme are picked here.
  const systemLight = new MediaQuery('prefers-color-scheme: light');
  $effect(() => {
    void [theme, look.current, systemLight.current];
    const ground = getComputedStyle(document.body).backgroundColor;
    for (const bar of document.querySelectorAll('meta[name="theme-color"]'))
      bar.setAttribute('content', ground);
  });

  const cycleTheme = () =>
    (theme = theme === 'system' ? 'dark' : theme === 'dark' ? 'light' : 'system');

  const onSignIn = $derived(page.url.pathname === '/signin');

  $effect(() => {
    if (!onSignIn) void session.load();
  });

  $effect(() => {
    if (session.status !== 'signed-out' || onSignIn) return;
    // Back to the same page after signing in, for example the connector's consent page.
    const here = page.url.pathname === '/' ? '' : `${page.url.pathname}${page.url.search}`;
    void goto(here ? `/signin?next=${encodeURIComponent(here)}` : '/signin');
  });

  // Back from GitHub after connecting an account.
  $effect(() => {
    if (session.status !== 'ready' || page.url.searchParams.get('github') !== 'linked') return;
    const login = session.me?.github?.login;
    if (login) toasts.show('ok', `GitHub connected as @${login}`);
    void goto(page.url.pathname, { replace: true, reset: false });
  });

  // The welcome guide, the first time someone signs in here. Not over the connector's consent
  // page: the person came to allow an app, and the guide waits for the next page they open.
  $effect(() => {
    if (session.status === 'ready' && session.me && page.url.pathname !== '/connect')
      guide.showIfNew(session.me.member.id);
  });

  let draft = $state<{ title: string; request: string } | null>(null);

  $effect(() => {
    if (session.status !== 'ready' || !session.projectId) return;
    board.start(session.projectId);
    live.connect();
    // Signed out (or gone): the stream closes and stops reopening itself.
    return () => live.disconnect();
  });
</script>

{#if onSignIn}
  {@render children()}
{:else if session.status === 'ready'}
  <div class="shell">
    <Sidebar {theme} oncycletheme={cycleTheme} />
    <main>
      {#if session.project}
        <!-- Every page reads the board's state, so a failed load is shown on every page. -->
        {#if board.error}
          <p class="load-error" role="alert">
            The board could not load: {board.error}
            <button class="btn ghost sm" onclick={() => void board.refresh()}>Try again</button>
          </p>
        {/if}
        <div class="view">{@render children()}</div>
      {:else}
        <div class="state">
          <h1>No projects yet</h1>
          <p class="muted">Ask an owner to add you to a project.</p>
        </div>
      {/if}
    </main>
  </div>
{:else if session.status === 'error'}
  <div class="state">
    <h1>Officina is unreachable</h1>
    <p class="muted">{session.error}</p>
    <button class="btn" onclick={() => session.load()}>Try again</button>
  </div>
{:else}
  <div class="state"><span class="loader" aria-label="Loading"></span></div>
{/if}

{#if session.status === 'ready' && guide.open}
  <Guide
    onclose={() => guide.close(session.me?.member.id)}
    onexample={(example) => {
      guide.close(session.me?.member.id);
      draft = example;
    }}
  />
{/if}
{#if draft}
  <NewRequest {draft} onclose={() => (draft = null)} />
{/if}

<Toasts />

<style>
  .shell {
    display: grid;
    grid-template-columns: var(--sidebar) minmax(0, 1fr);
    height: 100dvh;
  }

  main {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    min-width: 0;
    height: 100dvh;
    overflow: hidden;
  }

  .view {
    grid-row: 2;
    min-height: 0;
  }

  .load-error {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 10px 32px;
    border-bottom: 3px solid var(--rule);
    color: var(--danger);
  }

  .state {
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 6px;
    height: 100dvh;
    text-align: center;
  }

  .state h1 {
    margin: 0;
    font-size: 32px;
    font-weight: 800;
    font-stretch: 75%;
  }

  .loader {
    width: 14px;
    height: 14px;
    background: var(--text);
    animation: signal 1s ease-in-out infinite;
  }

  @media (max-width: 720px) {
    .shell {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(0, 1fr) auto;
    }

    .shell > :global(nav) {
      order: 2;
    }

    main {
      height: auto;
    }
  }
</style>
