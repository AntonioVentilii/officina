<!-- What the browser's tab, the history and, on every navigation, a screen reader call a page. -->
<script lang="ts">
  interface Props {
    name: string;
  }

  let { name }: Props = $props();
</script>

<svelte:head>
  <title>{name} · Officina</title>
</svelte:head>
