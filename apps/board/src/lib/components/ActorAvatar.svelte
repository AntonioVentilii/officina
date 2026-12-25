<!-- The mark of whoever did or wrote something: a person's letters, an agent's shape, or a short
     bar for Officina itself, neither a person nor an agent. -->
<script lang="ts">
  import type { TaskEvent } from '#lib/types.ts';
  import AgentAvatar from './AgentAvatar.svelte';
  import MemberAvatar from './MemberAvatar.svelte';

  interface Props {
    kind: TaskEvent['actorKind'];
    /** The agent's role; null for anyone else. */
    role: string | null;
    name: string;
    size: number;
  }

  let { kind, role, name, size }: Props = $props();
</script>

{#if kind === 'agent'}
  <AgentAvatar role={role ?? ''} label={name} {size} />
{:else if kind === 'member'}
  <MemberAvatar {name} {size} />
{:else}
  <span class="engine" style:--size="{size}px"></span>
{/if}

<style>
  .engine {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: var(--size);
    height: var(--size);
  }

  .engine::before {
    content: '';
    width: 12px;
    height: 3px;
    background: var(--text);
  }
</style>
