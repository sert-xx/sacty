import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { describeFailure } from '@sacty/application/errors';
import type { Ports, Release } from '@sacty/application/ports';
import type { Publisher } from '@sacty/contracts/backend';
import type { Backend } from '@sacty/contracts/config';
import type { Runner } from '@sacty/execution/cli';

import { confirmRecipient, publishTo } from '../src/recipient.js';

const image = 'worker:test';
const id = `sha256:${'a'.repeat(64)}`;
const socket = 'unix:///tmp/docker.sock';
const accepted = { confirmLogin: async () => undefined };

const configured = process.env.DOCKER_HOST;
beforeEach(() => {
  delete process.env.DOCKER_HOST;
});
afterEach(() => {
  if (configured === undefined) delete process.env.DOCKER_HOST;
  else process.env.DOCKER_HOST = configured;
});

interface Answers {
  host?: string;
  inspected?: { stdout?: string; code?: number };
}

/** Answers the two read-only calls. Anything else, such as reading the token, fails the test. */
function docker({ host = socket, inspected = { stdout: id } }: Answers = {}): { run: Runner; calls: string[] } {
  const calls: string[] = [];
  const run: Runner = async (program, args) => {
    const line = [program, ...args].join(' ');
    calls.push(line);
    if (line.startsWith('docker context inspect ')) return { stdout: Buffer.from(host), stderr: '', code: 0 };
    assert.equal(line, `docker --host ${socket} image inspect ${image} --format {{.Id}}`);
    const { stdout = '', code = 0 } = inspected;
    return { stdout: Buffer.from(stdout), stderr: 'synthetic', code };
  };
  return { run, calls };
}

/** Checks what a person would see. */
const shows =
  (expected: RegExp) =>
  (error: unknown): boolean => {
    const { message } = describeFailure(error);
    assert.match(message, expected);
    assert.doesNotMatch(message, /synthetic/);
    return true;
  };

test('a recipient is confirmed without reading the token or starting a container', async () => {
  const { run, calls } = docker();
  let logins = 0;
  const recipient = await confirmRecipient(image, undefined, run, {
    confirmLogin: async () => {
      logins++;
    },
  });
  assert.equal(recipient.image, image);
  assert.equal(typeof recipient.publisher, 'function');
  assert.deepEqual([calls.length, logins], [2, 1]);
});

test('a daemon elsewhere never becomes a recipient', async () => {
  const unused = { confirmLogin: () => assert.fail('asked GitHub') };
  for (const host of ['ssh://host', 'tcp://127.0.0.1:2375', '']) {
    const { run, calls } = docker({ host });
    await assert.rejects(
      confirmRecipient(image, undefined, run, unused),
      shows(/ローカルの Docker でのみ/),
      host,
    );
    assert.equal(calls.length, 1);
  }
  process.env.DOCKER_HOST = 'tcp://host:2375';
  const { run, calls } = docker();
  await assert.rejects(confirmRecipient(image, undefined, run, unused), shows(/DOCKER_HOST/));
  assert.equal(calls.length, 0);
});

test('an unknown image and a malformed name are refused', async () => {
  const unused = { confirmLogin: () => assert.fail('asked GitHub') };
  for (const inspected of [{ code: 1 }, { stdout: '' }, { stdout: 'sha256:abc' }]) {
    const { run } = docker({ inspected });
    await assert.rejects(confirmRecipient(image, undefined, run, unused), shows(/イメージ.*確認できません/));
  }
  for (const name of ['', '--privileged', 'worker test']) {
    const { run, calls } = docker();
    await assert.rejects(confirmRecipient(name, undefined, run, unused), /イメージ名/, name);
    assert.equal(calls.length, 0);
  }
});

test('a login that GitHub no longer accepts is refused', async () => {
  const revoked = { confirmLogin: () => Promise.reject(new Error('gh のログインを確認してください')) };
  await assert.rejects(confirmRecipient(image, undefined, docker().run, revoked), /gh のログイン/);
});

test('a cancellation is not reported as a problem of Docker', async () => {
  const run: Runner = () => Promise.reject(new Error('synthetic'));
  await assert.rejects(confirmRecipient(image, AbortSignal.abort(), run, accepted), { name: 'AbortError' });
});

const chosen: Publisher = async () => 'chosen';
const fixed: Publisher = async () => 'fixed';

/** Only the two ports that a publication uses. */
function publication(): { ports: Ports; opened: Backend[]; used: (Publisher | undefined)[] } {
  const opened: Backend[] = [];
  const used: (Publisher | undefined)[] = [];
  const ports: Pick<Ports, 'execution' | 'github'> = {
    execution: {
      open: () => assert.fail('opened a backend'),
      publisher: (backend) => {
        opened.push(backend);
        return fixed;
      },
    },
    github: {
      issue: () => assert.fail('read an issue'),
      publish: async ({ publisher }) => {
        used.push(publisher);
        return 'https://github.com/example/shop/pull/1';
      },
    },
  };
  return { ports: ports as Ports, opened, used };
}

const release = {} as Release;

test('a change from this host is published by the chosen image', async () => {
  const { ports, used } = publication();
  await publishTo({ image, publisher: chosen }, ports).github.publish(release);
  assert.deepEqual(used, [chosen]);
  // Without a recipient, nothing changes for the others.
  await ports.github.publish(release);
  assert.deepEqual(used, [chosen, undefined]);
});

test('a look at a pull request stays connected and never receives the login', async () => {
  const { ports, opened, used } = publication();
  const url = 'https://github.com/example/shop/pull/1';
  const look = { head: 'b'.repeat(40), status: 'open', draft: true } as const;
  const asked: unknown[][] = [];
  ports.github.inspectPullRequest = async (...args) => {
    asked.push(args);
    return look;
  };
  const { github } = publishTo({ image, publisher: chosen }, ports);
  assert.deepEqual(await github.inspectPullRequest?.(release, url), look);
  assert.deepEqual([asked, opened, used], [[[release, url]], [], []]);
  assert.equal(release.publisher, undefined);
});

test('a source from GitHub is only published by the image that its task fixed', async () => {
  const { ports, opened, used } = publication();
  const { execution, github } = publishTo({ image, publisher: chosen }, ports);
  const backend: Backend = { kind: 'docker', workspace: 'task', image };
  const publisher = execution.publisher(backend);
  await github.publish({ ...release, publisher });
  assert.deepEqual([opened, used], [[backend], [fixed]]);

  assert.throws(() => execution.publisher({ ...backend, image: id }), shows(/固定したイメージと一致しません/));
  for (const kind of ['manager', 'kubernetes', 'http'] as const) {
    assert.throws(() => execution.publisher({ kind, image }), shows(/ローカルの Docker ではない/), kind);
  }
  assert.equal(opened.length, 1);
});
