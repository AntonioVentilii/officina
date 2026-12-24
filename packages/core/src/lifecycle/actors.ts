import type { AgentRole } from './agent-roles';

/**
 * The connected app a member acted through: one OAuth grant of the Claude connector. `name` is the
 * name the app gave itself when it registered, unverified, copied onto each action so the history
 * still reads after the grant is revoked or its app is gone. Nothing decides on which app it is, but
 * an approval through any app is only proposed, for the member to confirm on the board.
 */
export interface ConnectedApp {
  readonly grantId: string;
  readonly name: string;
}

export type Actor =
  | {
      readonly kind: 'member';
      readonly memberId: string;
      /** Absent when the member acted on the board or through the CLI. */
      readonly via?: ConnectedApp;
    }
  | { readonly kind: 'agent'; readonly role: AgentRole; readonly version: number }
  | { readonly kind: 'engine' };

/**
 * How a connected app is told apart from another with the same name: the start of its grant's id,
 * shown on `/connect` and next to everything it did, so the two can be matched.
 */
export const connectionRef = (grantId: string): string => grantId.slice(0, 6).toUpperCase();

/** Officina itself acting: dispatching, recording GitHub events, blocking a failed step. */
export const ENGINE: Actor = { kind: 'engine' };

/** A member acting, through the connected app `via` when one acts for them. */
export const memberActor = (memberId: string, via?: ConnectedApp): Actor =>
  via ? { kind: 'member', memberId, via } : { kind: 'member', memberId };
