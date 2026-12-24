const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';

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
 * else to the first one left, so someone on a keyboard goes on from there instead of from the top
 * of the page. While the row it was in is still there, with nothing to press for the moment, the
 * focus waits for it rather than jump to another one.
 */
export const keepFocus = (container: HTMLElement) => {
  const document = container.ownerDocument;
  let last: Element | null = null;
  /** The container's own child that held the focus. */
  let row: Element | null = null;

  const entered = (event: FocusEvent) => {
    last = event.target instanceof Element ? event.target : null;
    row = [...container.children].find((child) => child.contains(last)) ?? null;
  };
  // A browser may say the focus left just before it removes the element, so it is judged after. It
  // also leaves a button switched off while its request runs, whose row may go once that lands.
  const left = () =>
    queueMicrotask(() => {
      if (!last || gone(last) || last.matches(':disabled')) return;
      if (!container.contains(document.activeElement)) last = null;
    });

  const observer = new MutationObserver((changes) => {
    if (!last || !gone(last)) return;
    const { activeElement } = document;
    if (activeElement !== last && activeElement !== document.body) return;
    const within = row && !gone(row) ? row : container;
    const next = [
      ...changes.flatMap((change) => [...change.addedNodes]).flatMap(focusablesIn),
      ...focusablesIn(within)
    ].filter((element) => within.contains(element));
    for (const element of next) {
      element.focus();
      // One hidden at this screen size does not take it.
      if (document.activeElement === element) return;
    }
  });

  container.addEventListener('focusin', entered);
  container.addEventListener('focusout', left);
  observer.observe(container, { childList: true, subtree: true });
  return () => {
    container.removeEventListener('focusin', entered);
    container.removeEventListener('focusout', left);
    observer.disconnect();
  };
};
