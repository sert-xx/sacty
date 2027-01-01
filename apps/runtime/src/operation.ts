import { digest } from '@sacty/contracts/digest';
import type { Readable, Writable } from 'node:stream';
import { parseJson } from '@sacty/contracts/json';
import type { ToolInput } from '@sacty/contracts/operations';
import { serveTool, useTool } from '@sacty/integrations/operations/invoke';

/** Runs only in an operation environment. Neither agent output nor the repository supplies stdin. */
export function directName({ connection, destination }: ToolInput['call']) {
  return 'SACTY_OPERATION_TOKEN_' + digest([connection, destination]).toUpperCase();
}
export async function externalCommand(command: string, stdin: Readable, stdout: Writable, stop: AbortSignal) {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stdin) {
    const part = Buffer.from(chunk);
    total += part.length;
    if (total > 256 * 1024) throw new Error();
    chunks.push(part);
  }
  const body = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as {
    input: ToolInput;
    token?: string;
  };
  if (command === 'operation-proxy') {
    const server = await serveTool(body.input, body.token ?? '');
    stdout.write('ready\n');
    const deadline = AbortSignal.any([stop, AbortSignal.timeout(130000)]);
    if (!deadline.aborted)
      await new Promise<void>((resolve) => deadline.addEventListener('abort', () => resolve(), { once: true }));
    await server.close();
    return;
  }
  if (body.token !== undefined) throw new Error();
  const result = await useTool(
    body.input,
    body.input.registration.route === 'disabled' ? process.env[directName(body.input.call)] : undefined,
  );
  stdout.write(JSON.stringify(result) + '\n');
}
