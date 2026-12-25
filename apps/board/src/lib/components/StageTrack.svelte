<script lang="ts">
  import { CLOSED, TRACK, stageHue, trackIndex } from '#lib/stages.ts';
  import type { Stage } from '#lib/types.ts';

  interface Props {
    stage: Stage;
    working?: boolean;
  }

  let { stage, working = false }: Props = $props();

  const current = $derived(trackIndex(stage));
  const closed = $derived(CLOSED.includes(stage));
</script>

<ol class="track stage-track" class:closed aria-label="Progress">
  {#each TRACK as step, index (step.label)}
    {@const state =
      stage === 'done' || index < current ? 'past' : index === current ? 'current' : 'future'}
    <li
      class={state}
      class:working={state === 'current' && working}
      style:--hue={step.stages[0] && stageHue(step.stages[0])}
      aria-current={state === 'current' ? 'step' : undefined}
    >
      <span class="bar"></span>
      <span class="label">{step.label}</span>
    </li>
  {/each}
</ol>

<style>
  /* A segmented rule: done steps are solid ink, the current one is thick, the rest a hairline. */
  .track {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 11.5px;
    font-stretch: 85%;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-3);
  }

  .bar {
    display: flex;
    align-items: flex-end;
    height: 6px;
  }

  .bar::before {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border);
  }

  .past .bar::before {
    height: 3px;
    background: var(--rule);
  }

  .current .bar::before {
    height: 6px;
    background: var(--rule);
  }

  .working .bar::before {
    animation: signal 1.2s ease-in-out infinite;
  }

  .current .label {
    color: var(--text);
    font-weight: 800;
  }

  .past .label {
    color: var(--text-2);
  }

  .closed {
    opacity: 0.45;
  }

  :global([data-look='tecnica']) li {
    font-family: var(--font-num);
    font-size: 11px;
    font-stretch: normal;
    letter-spacing: 0.02em;
  }

  :global([data-look='tecnica']) .current .label {
    font-weight: 500;
  }

  @media (max-width: 640px) {
    .current .label {
      white-space: nowrap;
    }

    /* Only the current step has room for its name; the others are only out of sight, so
       a screen reader still reads them. */
    li:not(.current) .label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
    }
  }
</style>
