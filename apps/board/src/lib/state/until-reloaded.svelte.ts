/**
 * Keeps what a board sent about one thing (a task, a learning) shown at work until a reload lands,
 * since only that says whether it went through. `shown` reads the thing on screen, which every
 * reload replaces, and `release` puts the buttons back. Returns what to do once the server
 * answered: reload, and release when the reload lands. Called while a component is set up, so its
 * effect ends with it.
 */
export const untilReloaded = <Shown extends object>(shown: () => Shown, release: () => void) => {
  /**
   * What was shown when a reload that did not land began. A failed one proves nothing, so the
   * action stays shown until another reload replaces this; one outrun by a newer load finds it
   * replaced already.
   */
  let heldOver = $state.raw<Shown | null>(null);

  $effect(() => {
    if (!heldOver || shown() === heldOver) return;
    heldOver = null;
    release();
  });

  return async (reload: () => Promise<boolean>) => {
    const before = shown();
    if (await reload()) release();
    else heldOver = before;
  };
};
