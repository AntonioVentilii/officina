import { z } from 'zod';

/** Words that say something: trimmed, and refused when nothing is left. */
export const text = z.string().trim().min(1);
