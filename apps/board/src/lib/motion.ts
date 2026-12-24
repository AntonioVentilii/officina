import { backOut, cubicOut } from 'svelte/easing';
import { crossfade, type TransitionConfig } from 'svelte/transition';
import { lessMotion } from '#lib/reduced-motion.ts';
import { look } from '#lib/state/look.svelte.ts';

/**
 * How cards move on the board. Only Fucina moves them, and never for someone who asked for less
 * motion; everywhere else they change in place, so every duration is 0.
 */
const moves = () => look.current === 'fucina' && !lessMotion();

// The board's first load fills every column at once: those cards appear, they do not arrive.
let settled = false;

/** Called once the board has drawn its first load; from then on a card that appears drops in. */
export const settle = () => {
  settled = true;
};

/** A card that changes column flies there; one that comes or goes on its own drops in or lifts out. */
const [send, receive] = crossfade({
  duration: () => (moves() ? 600 : 0),
  easing: cubicOut,
  fallback: (): TransitionConfig => ({
    duration: moves() && settled ? 450 : 0,
    easing: backOut,
    css: (t) => `transform: translateY(${(1 - t) * -24}px); opacity: ${t}`
  })
});

export { receive, send };

/** The cards that stay in a column make room for the one that comes, or close the gap it leaves. */
export const flipMs = () => (moves() ? 450 : 0);
