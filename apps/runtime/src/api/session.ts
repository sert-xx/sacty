import { mkdir, readFile, rm, writeFile, appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import type { ApiSession, ServiceInstruction, ServiceReceipt } from '@sacty/contracts/services';
import { canonicalJson, parseJson } from '@sacty/contracts/json';
import { validateServices } from '@sacty/domain/services';
import { read } from './transport.js';

export function directory(id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('invalid session');
  return join('/tmp', 'sacty-api-' + id);
}
export const proxyReady = '/tmp/sacty-api-ready';
const config = 'route.json';
const ledger = 'requests.jsonl';
function validate(session: ApiSession) {
  if (!Number.isSafeInteger(session.expires) || session.expires <= Date.now()) throw new Error('expired');
  validateServices(session.connections, true);
  for (const c of session.connections) {
    if (typeof c.write !== 'boolean' || !['standard', 'external', 'disabled'].includes(c.route))
      throw new Error('route');
  }
}
/** The launcher supplies this only through the container's private stdin. */
export async function install(input: AsyncIterable<Uint8Array | string>) {
  const session = parseJson(await read(input)) as ApiSession;
  validate(session);
  const dir = directory(session.id);
  if (session.connections.some((c) => c.route === 'standard' && c.authorization)) {
    // A sidecar can already accept exec while it is still starting its loopback listener.
    for (let i = 0; (await readFile(proxyReady, 'utf8').catch(() => '')) !== 'ready'; i++) {
      if (i >= 60) throw new Error('proxy unavailable');
      await delay(50);
    }
  }
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // An accepted submission may be retried with less remaining time. Never replace its grants.
    const present = await loadSession(session.id);
    if (canonicalJson(present.connections) !== canonicalJson(session.connections))
      throw new Error('different registration', { cause: error });
    return;
  }
  await writeFile(join(dir, config), canonicalJson(session), { flag: 'wx', mode: 0o400 });
}
export async function loadSession(id: string, expected?: ServiceInstruction[]) {
  const session = parseJson(await readFile(join(directory(id), config), 'utf8')) as ApiSession;
  if (session.id !== id) throw new Error('wrong session');
  validate(session);
  const scopes = session.connections.map(({ project, name, url, write }) => ({ project, name, url, write }));
  if (expected && canonicalJson(scopes) !== canonicalJson(expected)) throw new Error('different grant');
  return session;
}
export async function note(id: string, call: ServiceReceipt & { key: string; pending?: boolean }) {
  await appendFile(join(directory(id), ledger), JSON.stringify(call) + '\n', { mode: 0o600 });
}
export async function receipts(id: string) {
  let log = '';
  try {
    log = await readFile(join(directory(id), ledger), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const calls = new Map<string, ServiceReceipt>();
  for (const line of log.split('\n')) {
    if (!line) continue;
    const { key, name, method, status } = parseJson(line) as ServiceReceipt & { key: string };
    calls.set(key, { name, method, status });
  }
  return [...calls.values()];
}
export async function clearSession(id: string) {
  await rm(directory(id), { recursive: true, force: true });
}
