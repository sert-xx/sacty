/** Entirely synthetic, bundled only for the isolated network tests. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, connect, isIPv4 } from 'node:net';
import { readFile } from 'node:fs/promises';
import { digest } from '@sacty/contracts/digest';
import { spawnSync } from 'node:child_process';
import { listen } from '../http.js';
import { Journal } from '../journal.js';
import { session, type Access } from '../runtime.js';
import { createGuide, instructions, serveTool } from '../tool.js';
import { alias, email, mockEndpoint, order, replacement, synthetic, upstream } from './fixture.js';
import { alternate } from './alternate.js';

const origin = 'http://127.0.0.1:14672';
const port = 14673;
const control = 14674;
const db = '/tmp/operation.db';

async function reachable(host: string, destination: number): Promise<boolean> {
  const socket = connect({ host, port: destination });
  socket.setTimeout(2_000, () => socket.destroy(new Error('timeout')));
  try {
    await once(socket, 'connect');
    return true;
  } catch {
    return false;
  } finally {
    socket.destroy();
  }
}

async function sidecar(mode: string) {
  assert.ok(mode === 'standard' || mode === 'external');
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 256) throw new Error();
  }
  if (!/^e4test-[0-9a-f]{48}$/.test(input)) throw new Error();
  const { service } = await upstream(input, 14672);
  const endpoint = mockEndpoint(origin, input);
  const before = service.before;
  service.before = (call) => {
    // Count even a rejected duplicate. The upstream returns a conflict before its after hook.
    if (call.method === 'PUT') console.log('PUT', service.writes.length);
    return before(call);
  };
  service.after = (call, reply) => (call.method === 'PUT' ? { drop: true } : reply);
  const adapter = mode === 'standard' ? listen : alternate;
  await adapter(endpoint, port);
  console.log('listening', mode);
}

async function serve(mode: string) {
  assert.ok(mode === 'standard' || mode === 'external' || mode === 'disabled');
  // No account or token is supplied to this process on either proxy route.
  assert.ok(!Object.keys(process.env).some((name) => /^(OP_|CONFLUENCE_|SACTY_CREDENTIAL)/.test(name)));
  const token = mode === 'disabled' ? synthetic() : undefined;
  const local = token && (await upstream(token, 14672));
  const access: Access = mode === 'disabled' ? { mode, direct: mockEndpoint(origin, token!) } : { mode, port };
  const journal = new Journal(db);
  try {
    await serveTool(session(order(origin), access, journal));
    if (local) {
      assert.equal(local.service.writes.length, 1);
      assert.equal(local.service.stored.version, 8);
    }
  } finally {
    journal.close();
    if (local) await local.close();
  }
}

function assertClean(content: string | Buffer) {
  const base64 = Buffer.from(email + ':')
    .toString('base64')
    .slice(0, -4);
  for (const marker of ['e4test-', 'Basic ', base64, 'op://', 'test-session']) {
    if (content.includes(marker)) throw new Error('試験用の認証情報を検出しました');
  }
}

async function check(mode: string, restart: boolean) {
  const prompt = instructions({ connection: alias });
  assert.ok(!prompt.includes('127.0.0.1'));
  const guide = await createGuide('/tmp');
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const text = await readFile(guide + '/' + name, 'utf-8');
    assert.ok(text.length > 0 && prompt.startsWith(text));
  }
  const calls = [
    {
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'trial', version: '1' } },
    },
    { method: 'tools/list' },
    ...(restart ? ['reconcile', 'replace'] : ['inspect', 'replace']).map((action) => ({
      method: 'tools/call',
      params: {
        name: 'sacty_page',
        arguments: { connection: alias, action, ...(action === 'replace' && { document: replacement }) },
      },
    })),
  ];
  const input = calls.map((call, id) => JSON.stringify({ jsonrpc: '2.0', id, ...call }) + '\n').join('');
  const child = spawnSync(process.execPath, [process.argv[1], 'serve', mode], {
    input,
    encoding: 'utf8',
    timeout: 45_000,
    maxBuffer: 512 * 1024,
  });
  if (child.error || child.status !== 0) throw new Error('ツールを起動できません');
  assertClean(child.stderr);
  assertClean(child.stdout);
  assertClean(await readFile(db));
  const replies = child.stdout
    .trim()
    .split('\n')
    .map((line, index) => {
      const reply = JSON.parse(line);
      assert.equal(reply.id, index);
      return reply.result;
    });
  assert.equal(replies.length, calls.length);
  assert.equal(replies[0].protocolVersion, '2025-11-25');
  assert.equal(replies[1].tools.length, 1);
  const [tool] = replies[1].tools;
  assert.equal(tool.name, 'sacty_page');
  const results = replies.slice(2).map((reply) => JSON.parse(reply.content[0].text).outcome);
  const expected = restart || mode === 'disabled' ? 'applied' : 'unknown';
  assert.deepEqual(results, [restart ? 'applied' : 'current', expected]);
  console.log('PASS', mode, restart ? 'reconciled' : expected, digest([prompt, tool]));
}

async function main([action, mode]: string[]) {
  switch (action) {
    case 'hold': {
      // A peer must be able to reach this harmless positive control, but not the credential port.
      if (mode === 'worker') createServer((socket) => socket.end()).listen(control, '0.0.0.0');
      else setInterval(() => {}, 60_000);
      return;
    }
    case 'clean':
      return assertClean(await readFile(mode));
    case 'serve':
      return serve(mode);
    case 'proxy':
      return sidecar(mode);
    case 'check':
      return check(mode, false);
    case 'recover':
      return check(mode, true);
    case 'other': {
      if (!isIPv4(mode) || !(await reachable(mode, control)) || (await reachable(mode, port)))
        throw new Error();
      console.log('PASS peer reached the worker, not the credential listener');
      return;
    }
    case 'host': {
      if (await reachable('127.0.0.1', port)) throw new Error();
      console.log('PASS no host listener');
      return;
    }
    default:
      throw new Error();
  }
}
try {
  await main(process.argv.slice(2));
} catch {
  // Deliberately omit CLI arguments, process environments and upstream bodies.
  console.error('接続試験に失敗しました。実行環境と試験ログの進捗を確認してください。');
  process.exit(1);
}
