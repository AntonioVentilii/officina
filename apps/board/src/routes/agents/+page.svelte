<script lang="ts">
  import { goto } from '$app/navigation';
  import { session } from '#lib/state/session.svelte.ts';
  import AgentAvatar from '#lib/components/AgentAvatar.svelte';
  import RunRow from '#lib/components/RunRow.svelte';
  import { money, tokenParts } from '#lib/format.ts';
  import { board } from '#lib/state/board.svelte.ts';

  let open = $state<Record<string, boolean>>({});

  // Maintainers' page: the API refuses its data to anyone else.
  $effect(() => {
    if (session.project && !session.technical) void goto('/', { replace: true });
  });
</script>

<div class="page-scroll">
  <header class="page-head">
    <h1 class="page-title">Agents</h1>
    <p class="muted">
      {board.running.length
        ? `${board.running.length} working right now.`
        : 'Nobody is working right now.'}
      Recent sessions cost {money(board.runsCostCents) || '$0.00'} in total.
    </p>
  </header>

  <div class="roster">
    {#each board.agents as agent (agent.role)}
      <div class="agent" class:running={agent.running}>
        <AgentAvatar role={agent.role} label={agent.label} running={agent.running} size={40} />
        <div class="info">
          <strong>{agent.label}</strong>
          <span class="does">{agent.does}</span>
          <span class="numbers caps num">
            {[
              `${agent.runs} runs`,
              agent.success !== null ? `${agent.success}% ok` : '',
              agent.costCents ? money(agent.costCents) : ''
            ]
              .filter(Boolean)
              .join('   ')}
          </span>
          {#if agent.runs}
            <span class="numbers tokens caps num" title="Tokens of the runs that reported them">
              {tokenParts(agent.tokens).join('   ')}
            </span>
          {/if}
        </div>
      </div>
    {/each}
  </div>

  <h2 class="section-head">Sessions<span class="count num">{board.runs.length}</span></h2>
  {#if board.runs.length}
    <div class="runs">
      {#each board.runs as run (run.id)}
        <RunRow
          {run}
          showTask
          bind:open={() => open[run.id] ?? false, (value) => (open[run.id] = value)}
        />
      {/each}
    </div>
  {:else if board.loaded}
    <p class="empty">No sessions yet.</p>
  {/if}
</div>

<style>
  header p {
    max-width: 460px;
  }

  .roster {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    border-bottom: 1px solid var(--rule);
  }

  .agent {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 22px 20px 20px;
    border-right: 1px solid var(--rule);
  }

  .info {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    font-size: 13px;
    line-height: 1.4;
  }

  .info strong {
    font-size: 22px;
    font-weight: 800;
    font-stretch: 75%;
    line-height: 1.1;
  }

  .does {
    color: var(--text-2);
  }

  .numbers {
    margin-top: 6px;
    color: var(--text);
    white-space: pre;
  }

  .numbers.tokens {
    margin-top: 0;
    color: var(--text-2);
    white-space: pre-wrap;
  }

  h2,
  .runs,
  .empty {
    max-width: 1080px;
    margin-left: 32px;
    margin-right: 32px;
  }

  h2 {
    margin-top: 40px;
    margin-bottom: 0;
  }

  .runs {
    display: flex;
    flex-direction: column;
  }

  .empty {
    padding: 24px 0;
    color: var(--text-3);
  }

  /* Tecnica: each agent on a panel of its own. */
  :global([data-look='tecnica']) .roster {
    gap: 12px;
    padding: 20px 24px 0;
    border: 0;
  }

  :global([data-look='tecnica']) .agent {
    border: 1.5px solid var(--rule);
    background: var(--panel);
  }

  :global([data-look='tecnica']) .info strong {
    font-family: var(--font-display);
    font-size: 17px;
    font-weight: 700;
    font-stretch: normal;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  @media (max-width: 720px) {
    h2,
    .runs,
    .empty {
      margin-left: 16px;
      margin-right: 16px;
    }
  }
</style>
