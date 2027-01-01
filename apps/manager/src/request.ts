import type { IncomingMessage } from 'node:http';
import { finished } from 'node:stream/promises';

/**
 * Reads the rest of a request without storing it. Has to come before every
 * reply: closing a connection with unread data resets it, and the client could
 * lose the reply. The request timeout of the server limits the wait.
 */
export async function drain(request: IncomingMessage): Promise<void> {
  if (request.readableEnded || request.destroyed) return;
  request.resume();
  // Fails if the connection closes early. Then nobody is left to answer.
  await finished(request, { writable: false }).catch(() => undefined);
}
