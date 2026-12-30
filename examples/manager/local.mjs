// A deliberately small, independent Agent Manager v2 for a trusted local
// operator. Accept local source only. No database, workflow or GitHub access.
import { spawn } from 'node:child_process';
import { lstatSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
const [path, image, network] = process.argv.slice(2);
const socket = resolve(path);
const parent = lstatSync(dirname(socket));
if (
  !parent.isDirectory() ||
  parent.uid !== process.getuid() ||
  parent.mode & 0o077 ||
  !/^[a-zA-Z0-9][a-zA-Z0-9/._:@-]{0,299}$/.test(image || '') ||
  (network && network !== '--online')
)
  throw Error('Use a private directory (0700), image and optional --online');
const worker = '/usr/local/bin/sacty-runtime';
const label = 'sacty-v2.example/runtime';
const key = /^[0-9a-f]{32}$/;
const limit = 12 * 1024 * 1024;
const codes = { unavailable: 503, invalid: 400, conflict: 409, missing: 404, access: 403, source: 422 };
function requireThat(value, code = 'invalid') {
  if (!value) throw Error(code);
}
function parse(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    // Reported like any other input that is not an object.
  }
  requireThat(value && typeof value === 'object');
  return value;
}
function docker(args, data) {
  return new Promise((accept, reject) => {
    const proc = spawn('docker', args, { timeout: 75000 });
    const bufs = [];
    let total = 0;
    let stderr = '';
    proc.stdout.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) proc.kill();
      else bufs.push(chunk);
    });
    proc.stderr.on('data', (chunk) => {
      if (stderr.length < 2048) stderr += chunk;
    });
    proc.on('error', () => reject(Error('unavailable')));
    proc.stdin.on('error', () => {});
    proc.on('close', (rc) => {
      if (rc === 0 && total <= limit) return accept(Buffer.concat(bufs).toString().trim());
      const missing =
        args[0] === 'container' &&
        args[1] === 'inspect' &&
        (stderr.includes('No such container: ' + args.at(-1)) ||
          stderr.includes('No such object: ' + args.at(-1)));
      reject(
        Error(
          missing ? 'missing' : stderr.includes('worker exchange unavailable') ? 'starting' : 'unavailable',
        ),
      );
    });
    proc.stdin.end(data);
  });
}
async function handle(op, input) {
  const { spec: s, source, request } = input;
  requireThat(!input.publication, 'access');
  requireThat(
    s &&
      key.test(s.runtime) &&
      key.test(s.id) &&
      typeof s.image === 'string' &&
      Number.isInteger(s.ttl_seconds) &&
      s.ttl_seconds >= 5 &&
      s.ttl_seconds <= 7500,
  );
  // Only the permitted image starts or receives work. A task that was refused, or
  // whose image was withdrawn, must still be able to give up its own container.
  const permitted = s.image === image && !s.remote;
  requireThat(permitted || op === 'inspect' || op === 'remove', 'access');
  const name = 'sacty-v2-' + s.runtime;
  const args = ['runtime', s.runtime, 'local', String(Math.min(86400, s.ttl_seconds * 10))];
  const state = (phase) => ({ status: { phase, id: s.id } });
  const inspect = async () => {
    const raw = await docker([
      'container',
      'inspect',
      '--format',
      `{{.Id}}|{{index .Config.Labels "${label}"}}|{{.State.Status}}|{{.Config.Image}}|{{json .Config.Entrypoint}}|{{json .Config.Cmd}}`,
      name,
    ]);
    const [id, owner, phase, tag, entry, actual] = raw.split('|');
    requireThat(
      /^[a-f0-9]{64}$/.test(id) &&
        owner === s.runtime &&
        tag === s.image &&
        !s.remote &&
        (!s.instance || s.instance === id) &&
        entry === JSON.stringify([worker]) &&
        actual === JSON.stringify(args),
      'conflict',
    );
    return { id, phase };
  };
  let pod;
  try {
    pod = await inspect();
  } catch (err) {
    if (err.message !== 'missing') throw err;
    if (op === 'inspect') return state('missing');
    if (op === 'remove') return {};
    if (op !== 'ensure' || s.instance) throw err;
    try {
      await docker([
        'container',
        'create',
        '--name',
        name,
        '--label',
        label + '=' + s.runtime,
        '--user',
        '1000:1000',
        '--pull=never',
        '--rm',
        '--read-only',
        '--tmpfs',
        '/tmp:rw,exec,nosuid,nodev,size=1g,mode=1777',
        '--init',
        '--security-opt',
        'no-new-privileges',
        '--cap-drop',
        'ALL',
        '--memory',
        '2g',
        '--pids-limit',
        '256',
        '--cpus',
        '2',
        '--log-driver',
        'none',
        '--network',
        network ? 'bridge' : 'none',
        '--entrypoint',
        worker,
        image,
        ...args,
      ]);
    } catch {
      // A concurrent create or lost acknowledgement is resolved by inspection.
    }
    pod = await inspect();
  }
  const { id, phase } = pod;
  const live = phase === 'created' || phase === 'running';
  if (op === 'ensure') {
    requireThat(live, 'conflict');
    if (phase === 'created') await docker(['container', 'start', id]);
    return {};
  }
  if (op === 'remove') {
    await docker(['container', 'rm', '-f', id]);
    return {};
  }
  requireThat(['inspect', 'load', 'submit'].includes(op));
  // Without the permission, only the end of the container is disclosed.
  requireThat(permitted || !live, 'access');
  if (phase !== 'running') {
    if (op === 'inspect') return state(phase === 'created' ? 'starting' : 'lost');
    throw Error('unavailable');
  }
  requireThat((op === 'load') === Boolean(source) && (op === 'submit') === Boolean(request));
  requireThat(op === 'inspect' || s.instance === id, 'conflict');
  const cmd = { runtime: s.runtime, attempt: s.id, source, request };
  let reply;
  try {
    reply = JSON.parse(await docker(['exec', '-i', id, worker, 'runtime-exchange'], JSON.stringify(cmd)));
  } catch (err) {
    if (op === 'inspect' && err.message === 'starting') return state('starting');
    throw err;
  }
  if (reply.error) throw Error(reply.error);
  if (reply.status) reply.status.instance = id;
  return reply;
}
// A disconnected create still owns its place in the per-runtime queue.
// Do not acknowledge a simultaneous remove until creation has settled.
const busy = new Map();
async function exchange(op, input) {
  if (!['ensure', 'remove'].includes(op)) return handle(op, input);
  const id = input?.spec?.runtime;
  requireThat(typeof id === 'string' && key.test(id));
  const previous = busy.get(id) || Promise.resolve();
  const task = previous.catch(() => {}).then(() => handle(op, input));
  busy.set(id, task);
  try {
    return await task;
  } finally {
    if (busy.get(id) === task) busy.delete(id);
  }
}
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  try {
    requireThat(
      req.method === 'POST' &&
        req.headers.host === 'kouba.local' &&
        !('origin' in req.headers) &&
        !('sec-fetch-site' in req.headers) &&
        req.headers['x-kouba-protocol'] === '2' &&
        req.headers['content-type'] === 'application/json',
      'access',
    );
    requireThat(/^\/v2\/(ensure|inspect|load|submit|remove)$/.test(req.url));
    const chunks = [];
    let n = 0;
    for await (const chunk of req) {
      n += chunk.length;
      requireThat(n <= 64 * 1024 * 1024 + 4096);
      chunks.push(chunk);
    }
    const answer = await exchange(req.url.slice(4), parse(Buffer.concat(chunks).toString()));
    res.end(JSON.stringify(answer));
  } catch (err) {
    const error = Object.hasOwn(codes, err.message) ? err.message : 'unavailable';
    res.writeHead(codes[error]);
    res.end(JSON.stringify({ error }));
  }
});
const existing = lstatSync(socket, { throwIfNoEntry: false });
if (existing) {
  requireThat(existing.isSocket());
  const stale = await new Promise((done) => {
    const client = createConnection(socket);
    client.once('connect', () => {
      client.destroy();
      done(false);
    });
    client.once('error', (e) => done(e.code === 'ECONNREFUSED'));
  });
  const now = lstatSync(socket);
  requireThat(stale && now.ino === existing.ino && now.dev === existing.dev);
  unlinkSync(socket);
}
server.listen(socket, () => console.log('Manager ready'));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close());
