import { connect } from 'node:net';
import type { Readable } from 'node:stream';

import { maxRequest, maxResponse } from '@sacty/contracts/job';

import { type Operation, prefixes, receive } from './message.js';

/** Longer than the server keeps a connection, so that the server decides first. */
const deadlineMs = 70_000;

/**
 * Performs one operation on the server in this container and returns its reply.
 * The input only travels through streams, never through an argument, a variable
 * of the environment or a log.
 *
 * It can be repeated after any failure. The server starts an attempt only once.
 */
export async function exchange(path: string, operation: Operation, input: Readable): Promise<Buffer> {
  const body = operation === 'status' ? Buffer.alloc(0) : await receive(input, maxRequest);
  const socket = connect({ path });
  const timer = setTimeout(() => socket.destroy(), deadlineMs);
  try {
    const received = receive(socket, maxResponse);
    socket.end(Buffer.concat([Buffer.from(prefixes[operation]), body]));
    const reply = await received;
    if (reply.length === 0) throw new Error('実行先が要求を受け付けませんでした');
    return reply;
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}
