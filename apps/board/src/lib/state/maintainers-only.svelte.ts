import { goto } from '$app/navigation';
import { session } from '#lib/state/session.svelte.ts';

/**
 * Sends everyone else back to the board from a maintainers' page: the API refuses them its data.
 * The page calls it while it is set up.
 */
export const maintainersOnly = () => {
  $effect(() => {
    if (session.project && !session.technical) void goto('/', { replace: true });
  });
};
