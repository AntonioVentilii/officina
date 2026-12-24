/** Whether the person asked their system for less motion. */
export const lessMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * How long an animation run from code lasts: no time at all for someone who asked for less motion.
 * Svelte's transitions go through `element.animate`, which the rule in app.css does not reach.
 */
export const motionMs = (ms: number) => (lessMotion() ? 0 : ms);
