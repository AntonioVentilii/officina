/** Runs `work` as a component's effect would, until the returned function stops it. */
export const inEffect = (work: () => void): (() => void) =>
  $effect.root(() => {
    $effect(work);
  });
