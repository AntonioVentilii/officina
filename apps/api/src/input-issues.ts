import type { z } from 'zod';

/** What is wrong with an input, each problem with the field it is about, for whoever sent it. */
export const issuesText = (error: z.ZodError): string =>
  error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
