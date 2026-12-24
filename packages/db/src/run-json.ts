import { withoutNul } from '@officina/core';

/** A run's own value as `jsonb` text, whatever the agent put in it. */
export const runJson = (value: unknown): string => JSON.stringify(withoutNul(value));
