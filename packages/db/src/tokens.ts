import { createHash, randomBytes } from 'node:crypto';

/** A credential handed out once: a sign-in link's, a session's, a connected app's. */
export const newToken = () => randomBytes(32).toString('base64url');

/** The only form of a token the database keeps. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
