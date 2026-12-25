# Change the task lifecycle

For a new command, a new guardrail or a new rule about who may move a task. History: `feat(core,db): task lifecycle, lanes, approval policies and initial schema`, `feat(engine): low-risk results merge unchecked, GitHub reviews reach the builder, and a simpler board`.

1. Read `docs/architecture.md` sections 5 and 8 and decide what the rule is in words. If it changes who may approve, merge or see what, ask first; a person's right is checked with `can(member, action)` from the permission matrix (`packages/core/src/permissions.ts`), never a role written in `decide`.
2. Add the command or event to its union in `packages/core/src/lifecycle/` (`Command` in `commands.ts`, `DomainEvent` and `Guardrail` in `events.ts`, `DecisionError` in `decision.ts`), write its handler in the module of its concern and list it in `HANDLERS` (`decide.ts`). Keep it pure: anything the rule needs from the database comes in through the command or `DecideContext`.
3. Write the test first in `packages/core/test/lifecycle.test.ts` with `createDriver`: the allowed path, each refusal, and the events.
4. If the engine issues the command, do it in `packages/engine/src/tick.ts` or `step-apply.ts` through `applyCommand`, with a `guard` when it applies an agent's result.
5. A new `DecisionError` needs its words in `ERROR_TEXT` (`apps/api/src/task-errors.ts`); a new event the board shows needs its sentence in the module of the feature it belongs to (`plan-sentences.ts`, `build-sentences.ts`, `github-sentences.ts` and the others `timeline.ts` gathers, in `apps/board/src/lib`) and, if contributors may see it, its fields in `PUBLIC_FIELDS` (`apps/api/src/event-view.ts`). When the learner should read what the event holds, not only its name, it also needs its words in `packages/engine/src/learner-timeline.ts`.
6. Update `docs/architecture.md` (sections 5, 8 or 13) in the same pull request.
