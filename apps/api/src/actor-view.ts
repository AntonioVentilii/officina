import { CHECK_CHANNEL_LABELS, connectionRef, type Actor, type ConnectedApp } from '@officina/core';
import { roleLabel } from './labels';

export const actorLabel = (actor: Actor, names: ReadonlyMap<string, string>): string =>
  actor.kind === 'member'
    ? (names.get(actor.memberId) ?? 'a former member')
    : actor.kind === 'agent'
      ? roleLabel(actor.role)
      : 'Officina';

/**
 * A connected app, by the name it registered under (unverified) and its connection as `/connect`
 * lists it, so the trail tells one app from another.
 */
export const appView = (via: ConnectedApp) => ({
  id: via.grantId,
  label: CHECK_CHANNEL_LABELS.claude,
  client: via.name,
  connection: connectionRef(via.grantId)
});

/**
 * The connected app a member acted through, so the trail tells an action from Claude from a click
 * on the board; null for everything else.
 */
export const viaView = (actor: Actor) =>
  actor.kind === 'member' && actor.via ? appView(actor.via) : null;
