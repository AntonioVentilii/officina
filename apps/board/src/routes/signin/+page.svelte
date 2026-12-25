<script lang="ts">
  import { goto } from '$app/navigation';
  import { ApiError, post } from '#lib/api.ts';
  import Logo from '#lib/components/Logo.svelte';
  import { wordsFor } from '#lib/format.ts';
  import { returnPath } from '#lib/return-path.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { GitHubSignInProblem } from '#lib/types.ts';

  const PROBLEMS: Record<GitHubSignInProblem, string> = {
    github_mismatch: 'The GitHub sign-in did not match this browser; try again.',
    github_expired: 'The GitHub sign-in expired; try again.',
    github_not_linked:
      'This GitHub account is not linked to a member yet: sign in with an invite link, then connect GitHub.',
    github_linked_elsewhere:
      'This GitHub account is connected to another member: they need to disconnect it first.'
  };

  let status = $state<'working' | 'no-link' | 'failed' | 'unanswered' | 'confirm'>('working');
  let message = $state('');
  let github = $state(false);

  const next = returnPath(new URLSearchParams(location.search).get('next') ?? '', location.origin);
  // Starting from the sign-in page only ever signs in; linking an account is a POST from the board.
  const githubHref = `/auth/github/start${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`;

  $effect(() => {
    fetch('/auth/options')
      .then((response) => response.json() as Promise<{ github: boolean }>)
      .then((options) => (github = options.github))
      .catch(() => {});
    const error = new URLSearchParams(location.search).get('error');
    if (error) {
      status = 'failed';
      message = wordsFor(PROBLEMS, error, 'The sign-in did not complete; try again.');
    }
  });

  /** A link not spent yet: it signs in someone else than this browser has, or got no answer. */
  let held = $state('');

  const spend = (token: string, replace: boolean) => {
    status = 'working';
    post('/auth/redeem', { token, replace })
      .then(async () => {
        // Whoever was signed in before is not who this link signs in.
        session.me = null;
        await session.load();
        await goto(next, { replace: true });
      })
      .catch(async (error: Error) => {
        if (error instanceof ApiError && error.status === 409) {
          // Only for the name in the question; without it the question still stands.
          await session.load().catch(() => {});
          held = token;
          status = 'confirm';
          return;
        }
        message = error.message;
        if (error instanceof ApiError && error.status < 500) {
          status = 'failed';
          return;
        }
        // The server was away, as during a restart: the link is still good, and only this page has it.
        held = token;
        status = 'unanswered';
      });
  };

  const redeem = () => {
    const token = location.hash.slice(1);
    // The link is spent on first use; drop it from the address bar and history straight away.
    history.replaceState(null, '', `/signin${location.search}`);
    if (!token) {
      if (status === 'working' && !new URLSearchParams(location.search).get('error'))
        status = 'no-link';
      return;
    }
    spend(token, false);
  };

  // A link pasted while this page is open only changes the fragment, which is not a navigation.
  $effect(() => {
    redeem();
    window.addEventListener('hashchange', redeem);
    return () => window.removeEventListener('hashchange', redeem);
  });
</script>

<div class="page">
  <div class="card">
    <Logo size={48} />
    <h1 class="page-title">Officina</h1>
    {#if status === 'working'}
      <p class="muted">Signing you in…</p>
    {:else if status === 'confirm'}
      <p>
        You are signed in as <strong>{session.me?.member.name ?? 'someone else'}</strong>. This link
        signs in a different member.
      </p>
      <div class="choices">
        <button class="btn primary" onclick={() => spend(held, true)}>Use this link</button>
        <a class="btn ghost" href={next}>Stay signed in</a>
      </div>
    {:else if status === 'unanswered'}
      <p class="error" role="alert">{message}</p>
      <div class="choices">
        <button class="btn primary" onclick={() => spend(held, false)}>Try again</button>
      </div>
    {:else if status === 'failed'}
      <p class="error">{message}</p>
      <p class="muted">Ask an owner for a new link.</p>
      {#if github}
        <a class="btn github" href={githubHref} data-sveltekit-reload> Sign in with GitHub </a>
      {/if}
    {:else}
      <p class="muted">Sign in with the link an owner sent you.</p>
      {#if github}
        <a class="btn github" href={githubHref} data-sveltekit-reload> Sign in with GitHub </a>
        <p class="faint small">Works once you have connected GitHub from the board.</p>
      {/if}
      <p class="faint small">
        Owners get one with <code>scripts/officina login-link</code>, and add people with
        <code>scripts/officina invite</code>.
      </p>
    {/if}
  </div>
</div>

<style>
  :global([data-look='tecnica']) .card {
    padding: 24px;
    border: 1.5px solid var(--rule);
    background: var(--panel);
  }

  .page {
    display: grid;
    place-items: center;
    min-height: 100dvh;
    padding: 24px;
  }

  .card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    width: min(420px, 100%);
    padding: 28px 0 0;
    border-top: 6px solid var(--rule);
  }

  h1 {
    margin: 18px 0 14px;
  }

  p {
    margin: 2px 0;
  }

  .github {
    margin: 12px 0 4px;
  }

  .choices {
    display: flex;
    gap: 8px;
    margin: 12px 0 4px;
  }

  .error {
    color: var(--danger);
    font-weight: 600;
  }

  .small {
    font-size: 12.5px;
    line-height: 1.6;
  }

  code {
    font-family: var(--font-mono);
    font-size: 11.5px;
    padding: 1px 4px;
    background: var(--tint);
  }
</style>
