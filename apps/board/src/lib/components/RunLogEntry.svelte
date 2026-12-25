<script lang="ts">
  import { ChevronRight, CircleAlert, CircleCheck, GitPullRequest, Undo2 } from '@lucide/svelte';
  import type { Block } from '#lib/run-log.ts';
  import type { Run } from '#lib/types.ts';
  import AgentAvatar from './AgentAvatar.svelte';
  import Markdown from './Markdown.svelte';

  interface Props {
    block: Block;
    run: Run;
  }

  let { block, run }: Props = $props();

  const lines = (text: string) => text.split('\n').length;
  const prNumber = (payload: unknown) => (payload as { number?: number }).number;
  const prUrl = (payload: unknown) => (payload as { url?: string }).url;
</script>

{#if block.kind === 'brief'}
  <details class="brief">
    <summary
      ><ChevronRight size={13} class="chev" />Brief from Officina
      <span class="faint">· {lines(block.text)} lines</span></summary
    >
    <pre>{block.text}</pre>
  </details>
{:else if block.kind === 'message'}
  <div class="message">
    <span class="mark"><AgentAvatar role={run.role} label={run.label} size={16} /></span>
    <Markdown source={block.text} />
  </div>
{:else if block.kind === 'thinking'}
  <div class="thinking">Thought{block.count > 1 ? ` ×${block.count}` : ''}</div>
{:else if block.kind === 'tool'}
  <details class="tool" class:error={block.result?.isError}>
    <summary>
      <ChevronRight size={13} class="chev" />
      <span class="name mono">{block.name}</span>
      <span class="summary mono">{block.summary}</span>
      {#if !block.result}<span class="spinner" role="img" aria-label="Running"></span>{/if}
    </summary>
    {#if block.result}
      <pre class="output">{block.result.text || '(no output)'}</pre>
    {/if}
  </details>
{:else if block.kind === 'submitted'}
  <div class="event ok">
    <CircleCheck size={14} />Submitted its result: <strong>{block.outcome}</strong>
  </div>
{:else if block.kind === 'feedback'}
  <div class="event warn">
    <Undo2 size={14} /><span>Officina sent the result back: {block.text}</span>
  </div>
{:else if block.kind === 'error'}
  <div class="event danger"><CircleAlert size={14} /><span>{block.text}</span></div>
{:else if block.kind === 'officina' && block.type === 'pull_request_opened'}
  <a class="event info" href={prUrl(block.payload)} target="_blank" rel="noopener noreferrer">
    <GitPullRequest size={14} />Officina opened pull request #{prNumber(block.payload)}
  </a>
{/if}

<style>
  summary {
    display: flex;
    align-items: center;
    gap: 7px;
    cursor: pointer;
    list-style: none;
    min-width: 0;
  }

  summary::-webkit-details-marker {
    display: none;
  }

  summary :global(.chev) {
    flex: none;
    color: var(--text-2);
    transition: transform 0.15s;
  }

  details[open] > summary :global(.chev) {
    transform: rotate(90deg);
  }

  .brief summary {
    font-size: 12.5px;
    color: var(--text-2);
  }

  pre {
    margin: 6px 0 2px 20px;
    padding: 10px 12px;
    max-height: 300px;
    overflow: auto;
    background: var(--panel);
    border-left: 2px solid var(--rule);
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-2);
  }

  .message {
    position: relative;
    padding: 6px 0 4px;
  }

  .mark {
    position: absolute;
    top: 8px;
    left: -26px;
    color: var(--text);
  }

  /* Its code is wider than the other looks' drawings. */
  :global([data-look='tecnica']) .mark {
    left: -32px;
  }

  .message :global(.md) {
    font-size: 14px;
  }

  .thinking {
    font-size: 12.5px;
    font-style: italic;
    color: var(--text-3);
    padding-left: 20px;
  }

  .tool summary {
    height: 26px;
    font-size: 12px;
  }

  .tool .name {
    flex: none;
    padding: 1px 6px;
    font-size: 11px;
    font-weight: 600;
    color: var(--on-ink);
    background: var(--rule);
  }

  .tool .summary {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text);
  }

  .tool.error .name {
    background: var(--danger);
    color: #ffffff;
  }

  .tool.error .output {
    color: var(--danger);
    border-left-color: var(--danger);
  }

  .spinner {
    flex: none;
    width: 8px;
    height: 8px;
    background: var(--text);
    animation: signal 0.8s ease-in-out infinite;
  }

  .event {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 0;
    font-size: 13px;
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
  }

  .event span {
    min-width: 0;
  }

  .event :global(svg) {
    flex: none;
    margin-top: 2px;
  }

  .event.ok strong {
    font-weight: 800;
  }

  .event.danger {
    color: var(--danger);
    border-color: var(--danger);
  }

  .event.info {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
</style>
