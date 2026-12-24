/*
 * What a gate approves, as the text plans, approvals and proposals carry: the version of a spec, or
 * the head commit of a result.
 */

const HEAD = 'sha:';

export const specSubject = (version: number): string => `spec:${version}`;

export const headSubject = (headSha: string): string => `${HEAD}${headSha}`;

/** The head commit a subject names; `null` for a spec's. */
export const headOfSubject = (subject: string): string | null =>
  subject.startsWith(HEAD) ? subject.slice(HEAD.length) : null;
