const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';

/** Switched off, or hidden, while what it started is at work: a browser takes the focus away. */
const away = (element: Element) => element.matches(':disabled') || !element.checkVisibility();

/** Removed from the page, or on its way out with an animation. */
const gone = (element: Element) => !element.isConnected || element.closest('[inert]') !== null;

const focusablesIn = (node: Node): HTMLElement[] =>
  node instanceof HTMLElement
    ? [
        ...(node.matches(FOCUSABLE) ? [node] : []),
        ...node.querySelectorAll<HTMLElement>(FOCUSABLE)
      ].filter((element) => !gone(element))
    : [];

/**
 * An attachment for a container whose pressed button gives way to a form, a form to its buttons, or
 * whose rows go away once dealt with: the focus goes to the first control that took their place, or
 * else to the nearest row left, so someone on a keyboard goes on from there instead of from the top
 * of the page. While the row it was in is still there, with nothing to press for the moment, the
 * focus waits for it rather than jump to another one.
 */
export const keepFocus = (container: HTMLElement) => {
  const document = container.ownerDocument;
  let last: HTMLElement | null = null;
  /**
   * What held the focus and all that is round it, up to the container's own child, each with its
   * siblings from the nearest: those after it first.
   */
  let trail: { readonly element: Element; readonly siblings: readonly Element[] }[] = [];

  const entered = (event: FocusEvent) => {
    last = event.target instanceof HTMLElement ? event.target : null;
    trail = [];
    for (let at: Element | null = last; at && at !== container; at = at.parentElement) {
      const level = [...(at.parentElement?.children ?? [])];
      const index = level.indexOf(at);
      const siblings = [...level.slice(index + 1), ...level.slice(0, index).reverse()];
      trail.push({ element: at, siblings });
    }
  };
  // A browser may say the focus left just before it removes the element, so it is judged after. It
  // also leaves a button that is away, which may be back or gone once its request lands.
  const left = () =>
    queueMicrotask(() => {
      if (!last || gone(last) || away(last)) return;
      if (!container.contains(document.activeElement)) last = null;
    });

  /** Moves the focus to what took the place of the element that had it. */
  const follow = (changes: readonly MutationRecord[]) => {
    const outermost = trail.at(-1)?.element;
    const within = outermost && !gone(outermost) ? outermost : container;
    const nearest = trail.findLast(({ element }) => gone(element))?.siblings.flatMap(focusablesIn);
    const next = [
      ...changes.flatMap((change) => [...change.addedNodes]).flatMap(focusablesIn),
      ...(nearest ?? []),
      ...focusablesIn(within)
    ].filter((element) => within.contains(element));
    for (const element of next) {
      // Whoever dealt with a row may be reading further down by the time it goes.
      element.focus({ preventScroll: within === container || nearest?.includes(element) });
      // One hidden at this screen size does not take it.
      if (document.activeElement === element) return;
    }
  };

  const observer = new MutationObserver((changes) => {
    const { activeElement } = document;
    if (!last || (activeElement !== last && activeElement !== document.body)) return;
    if (gone(last)) follow(changes);
    // Back after its action was refused.
    else if (activeElement !== last && !away(last)) last.focus();
  });

  container.addEventListener('focusin', entered);
  container.addEventListener('focusout', left);
  observer.observe(container, {
    childList: true,
    subtree: true,
    attributeFilter: ['class', 'disabled']
  });
  return () => {
    container.removeEventListener('focusin', entered);
    container.removeEventListener('focusout', left);
    observer.disconnect();
  };
};
