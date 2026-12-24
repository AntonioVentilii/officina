import { flushSync } from 'svelte';
import type { Look } from '#lib/types.ts';
import { session } from './session.svelte';

/** Read before first paint by the script in app.html too, so keep the key in step with it. */
export const LOOK_KEY = 'officina.look';

/**
 * The default first: it applies on pages before a project is known, such as signing in, as core's
 * `DEFAULT_BOARD_LOOK` does for a project whose config names none.
 */
export const LOOKS = [
  { id: 'fucina', label: 'Fucina' },
  { id: 'modernista', label: 'Modernista' },
  { id: 'tecnica', label: 'Tecnica' }
] as const satisfies readonly { readonly id: Look; readonly label: string }[];

const isLook = (value: unknown): value is Look => LOOKS.some((option) => option.id === value);

const read = (): Look | null => {
  try {
    const value = localStorage.getItem(LOOK_KEY);
    return isLook(value) ? value : null;
  } catch {
    return null;
  }
};

/** The member's own pick wins; until they make one, the project's default from its config. */
class LookState {
  chosen = $state<Look | null>(read());

  // The API sends each project's look with its default already applied.
  current = $derived<Look>(this.chosen ?? session.project?.look ?? LOOKS[0].id);

  /** The current look with its label. */
  option = $derived(LOOKS.find((option) => option.id === this.current) ?? LOOKS[0]);
  /** The look after the current one, the last leading back to the first. */
  next = $derived(LOOKS[LOOKS.indexOf(this.option) + 1] ?? LOOKS[0]);

  /** True while the page animates from one look to the other; picks wait until it is done. */
  switching = $state(false);

  /** `from` is where the pick happened: the new look grows out of it in a circle. */
  choose(look: Look, from?: { x: number; y: number }) {
    if (this.switching || look === this.current) return;
    const apply = () => {
      // The view transition snapshots the page right after this returns, so every component and
      // the layout's data-look effect must already show the new look.
      flushSync(() => (this.chosen = look));
      try {
        localStorage.setItem(LOOK_KEY, look);
      } catch {
        // The look then lasts for this visit only.
      }
    };
    const root = document.documentElement;
    if (
      typeof document.startViewTransition !== 'function' ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      apply();
      return;
    }
    this.switching = true;
    root.dataset.lookSwitching = '';
    const x = from?.x ?? innerWidth / 2;
    const y = from?.y ?? innerHeight / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const transition = document.startViewTransition(apply);
    transition.ready
      .then(() =>
        root.animate(
          { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
          {
            duration: 700,
            easing: 'cubic-bezier(0.65, 0, 0.35, 1)',
            pseudoElement: '::view-transition-new(root)'
          }
        )
      )
      .catch(() => {
        // The browser skipped the animation, for example in a hidden tab: the look changed anyway.
      });
    transition.finished
      .finally(() => {
        delete root.dataset.lookSwitching;
        this.switching = false;
      })
      .catch(() => {
        // Only `apply` failing ends here, and the browser has reported that already.
      });
  }
}

export const look = new LookState();

/** Picks a look from the button pressed for it: the new look grows out of that button. */
export const pickLook = (id: Look, event: MouseEvent & { currentTarget: HTMLElement }) => {
  const box = event.currentTarget.getBoundingClientRect();
  look.choose(id, { x: box.left + box.width / 2, y: box.top + box.height / 2 });
};
