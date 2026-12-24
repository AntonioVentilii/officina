import { Elysia } from 'elysia';
import { createAccountRoutes } from './account-routes';
import type { BoardApiDependencies } from './api-dependencies';
import { createAuthRoutes } from './auth-routes';
import { HttpError } from './http';
import { createProjectRoutes } from './project-routes';
import { signedIn } from './session-viewer';
import { createStream } from './stream';
import { TaskCommandError } from './task-errors';
import { createTaskRoutes } from './task-routes';

/** The board's API: every `/api` and `/auth` route, each group in a module of its own. */
export const createBoardApi = (deps: BoardApiDependencies) => {
  const stream = createStream(deps);
  return (
    new Elysia()
      // Before the routes, so it covers every group of them.
      .error({ HttpError, TaskCommandError })
      .onError(({ code, error, set }) => {
        if (code === 'HttpError') {
          set.status = error.status;
          return { error: error.message };
        }
        if (code === 'TaskCommandError') {
          set.status = error.status;
          return { error: error.message };
        }
      })
      .use(createAuthRoutes(deps))
      .use(createAccountRoutes(deps))
      .get('/api/stream', async ({ request }) =>
        stream(await signedIn(deps.pool, request), request)
      )
      .use(createTaskRoutes(deps))
      .use(createProjectRoutes(deps))
  );
};
