<!-- A page's name: its heading, and the title of its tab. -->
<script lang="ts">
  import type { HTMLAttributes } from 'svelte/elements';
  import TabTitle from './TabTitle.svelte';

  interface Props extends HTMLAttributes<HTMLHeadingElement> {
    name: string;
  }

  let { name, ...rest }: Props = $props();
</script>

<TabTitle {name} />
<h1 class="page-title" {...rest}>{name}</h1>
