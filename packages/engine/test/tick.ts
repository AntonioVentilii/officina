import { errorText } from '@officina/core';
import { collectDueSteps, runAgentStep, type EngineDependencies } from '../src';

/**
 * One pass over a project, then every step it finds due run to its end: what the scheduler does
 * without waiting for the steps. One that throws is reported, and the others still finish.
 */
export const tick = async (deps: EngineDependencies, projectId: string) => {
  const { due, ...pass } = await collectDueSteps(deps, projectId);
  const steps = await Promise.all(
    due.map(async (step) => ({
      ...step,
      result: await runAgentStep(deps, step.taskId, step.role).catch((error: unknown) => ({
        status: 'error' as const,
        message: errorText(error)
      }))
    }))
  );
  return { ...pass, steps };
};
