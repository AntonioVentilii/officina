<!-- The project's access log, for owners: who got in and how, the latest first, and older on demand. -->
<script lang="ts">
  import { get } from '#lib/api.ts';
  import { ago, dateTime } from '#lib/format.ts';
  import { latestOnly } from '#lib/latest.ts';
  import { refreshesProject } from '#lib/live-events.ts';
  import { clock } from '#lib/state/clock.svelte.ts';
  import { live } from '#lib/state/live.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import { toasts } from '#lib/state/toasts.svelte.ts';
  import type { AccessEvent } from '#lib/types.ts';

  type AccessLog = { readonly events: readonly AccessEvent[]; readonly more: boolean };
  let accessLog = $state<AccessLog | null>(null);
  let readingOlder = $state(false);
  // Bumped when a member changes (a rename, which the log records), so it is read again.
  let logVersion = $state(0);
  $effect(() =>
    live.subscribe((event) => {
      if (refreshesProject(event, session.projectId)) logVersion++;
    })
  );
  // A slow answer for a project no longer selected must not replace the selected one's log.
  const latestLog = latestOnly();
  $effect(() => {
    const projectId = session.projectId;
    void logVersion;
    const stale = latestLog();
    accessLog = null;
    if (!projectId || !session.can('see_access_log')) return;
    get<AccessLog>(`/api/projects/${projectId}/access-log`)
      .then((answer) => {
        if (!stale()) accessLog = answer;
      })
      .catch((error: Error) => {
        if (!stale()) toasts.show('error', error.message);
      });
  });

  const showOlder = async (shown: AccessLog) => {
    readingOlder = true;
    try {
      const older = await get<AccessLog>(
        `/api/projects/${session.projectId}/access-log?before=${shown.events.at(-1)!.id}`
      );
      // Read again meanwhile, or another project's by now: these older events follow neither.
      if (accessLog === shown)
        accessLog = { events: [...shown.events, ...older.events], more: older.more };
    } catch (error) {
      toasts.show('error', (error as Error).message);
    } finally {
      readingOlder = false;
    }
  };
</script>

{#if accessLog}
  <section class="log">
    <h2>Access log</h2>
    <p class="muted">
      Sign-ins and sign-outs, sign-in links and who sent them, GitHub accounts, and the apps each
      member let act as them through the Claude connector. Kept for a year.
    </p>
    {#if accessLog.events.length === 0}
      <p class="muted">Nothing yet.</p>
    {:else}
      <ol>
        {#each accessLog.events as event (event.id)}
          <li>
            <time class="num" datetime={event.at} title={dateTime(event.at)}
              >{ago(event.at, clock.now)}</time
            >
            <span><strong>{event.member}</strong> {event.text}</span>
          </li>
        {/each}
      </ol>
      {#if accessLog.more}
        {@const shown = accessLog}
        <button class="btn sm" disabled={readingOlder} onclick={() => showOlder(shown)}>
          Show older
        </button>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .log {
    max-width: 1040px;
    margin: 36px 32px 0;
  }

  .log h2 {
    margin: 0;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--rule);
    font-size: 22px;
    font-weight: 800;
    font-stretch: 75%;
  }

  .log > p {
    margin: 10px 0;
    max-width: 560px;
  }

  .log ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .log li {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    gap: 16px;
    padding: 9px 4px;
    border-bottom: 1px solid var(--border);
    font-size: 13.5px;
  }

  .log time {
    color: var(--text-2);
  }

  .btn {
    margin-top: 12px;
  }

  @media (max-width: 720px) {
    .log {
      margin: 28px 16px 0;
    }

    .log li {
      grid-template-columns: minmax(0, 1fr);
      gap: 2px;
    }
  }
</style>
