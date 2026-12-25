import type { z } from 'zod';

/** What a schema found wrong, one line for each issue with the path it is at. */
export const issueLines = (error: z.ZodError): string[] =>
  error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
