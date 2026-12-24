import type { ManagedAgentsPort } from './port';

/** Best-effort: whoever interrupts a session has settled its run already, whether it took it or not. */
export const interruptSession = (
  port: Pick<ManagedAgentsPort, 'send'>,
  sessionId: string
): Promise<void> => port.send(sessionId, [{ type: 'user.interrupt' }]).catch(() => {});
