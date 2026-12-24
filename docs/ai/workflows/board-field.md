# Show something new on the board

History: `feat(board): kanban board with live agent logs, task page, inbox and agents`, `feat(board): two selectable looks, Modernista and Tecnica`, `feat(core,board): fucina, a lively new default look with an animated mark for each agent`.

1. Read the data in `packages/db/src/board.ts` (the row) and shape it for people in `apps/api/src/board.ts` (the view, or the `*-view.ts` module beside it that owns that part). Decide there who may see it with `can` (`packages/core/src/permissions.ts`): members with `see_runs` see technical detail, everyone else only what states a decision.
2. Test the view in `apps/api/test/board.test.ts`, for a maintainer and for a contributor.
3. Mirror the field in `apps/board/src/lib/types.ts` and render it in the component that owns that part of the surface, reusing what [the catalog](../reusability.md) lists. Agent-written text goes through `Markdown.svelte`.
4. When the looks draw it differently, branch once (`look.current`, CSS under `[data-look='tecnica']`, or Fucina's rule in `src/fucina.css` keyed on the component's root class). Keep the meaning of yellow (waiting on you) and red (an error).
5. Run `bun run check:board` and `bun run build:board`, and update `docs/architecture.md` section 9 when a surface changes.
