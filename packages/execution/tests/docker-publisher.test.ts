import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import type { Publication } from '@sacty/contracts/backend';

import { dockerPublisher } from '../src/docker-publisher.js';
import { attemptId, commit, fakeRunner, image, inputJson, inputText, token } from './support.js';

const publication: Publication = {
  id: attemptId,
  github: 'test/example',
  branch: 'main',
  base: commit,
  issue: 1,
  title: 'title',
  message: 'message',
  patch: 'patch',
  body: 'body',
};
const head = 'b'.repeat(40);
const volume = 'c'.repeat(64);
const keeper = 'd'.repeat(64);
const pinned = `sha256:${'e'.repeat(64)}`;

// The test runner gives every file its own process.
beforeEach(() => {
  delete process.env['DOCKER_HOST'];
});

test('a publication reads the login from a read-only mount and leaves nothing behind', async () => {
  for (const scenario of ['success', 'prepare failure', 'publish failure', 'wrong output']) {
    const { run, calls } = fakeRunner((call) => {
      const { program, args, line } = call;
      assert.ok(!line.includes(token));
      if (program === 'gh') return { stdout: `${token}\n` };
      if (args[0] === 'context') return { stdout: 'unix:///tmp/docker.sock\n' };
      assert.deepEqual(args.slice(0, 2), ['--host', 'unix:///tmp/docker.sock']);
      switch (args[2]) {
        case 'image':
          return { stdout: `${pinned}\n` };
        case 'volume':
          return { stdout: `${volume}\n` };
        case 'exec':
          assert.equal(args[4], keeper);
          assert.equal(inputText(call), token);
          return { code: scenario === 'prepare failure' ? 1 : 0 };
        case 'run':
          if (args.includes('-d')) {
            assert.match(line, /--network none /);
            return { stdout: `${keeper}\n` };
          }
          assert.match(
            line,
            new RegExp(`src=${volume},dst=/auth,volume-nocopy,readonly .*GH_CONFIG_DIR=/auth`),
          );
          assert.match(line, new RegExp(`${pinned} 120 /usr/local/bin/sacty-github$`));
          assert.deepEqual(inputJson(call), publication);
          return {
            code: scenario === 'publish failure' ? 1 : 0,
            stdout: scenario === 'success' ? head : token,
          };
        default:
          return {};
      }
    });
    const published = dockerPublisher(image, run)(publication);
    if (scenario === 'success') assert.equal(await published, head);
    else await assert.rejects(published, { code: 'unavailable' }, scenario);
    const cleanup = calls.slice(-2).map(({ args }) => args.slice(2).join(' '));
    assert.deepEqual(cleanup, [`rm -f ${keeper}`, `volume rm ${volume}`], scenario);
  }
});

test('only the exact statement of the publisher proves a rejection', async () => {
  const cases: [stdout: string, code: number, expected: string][] = [
    ['{"error":"unwritten"}\n', 1, 'unwritten'],
    ['{"error":"refused"}\n', 1, 'refused'],
    ['{"error":"collision"}\n', 1, 'collision'],
    // The time limit, an interrupted CLI, and an image with another contract.
    ['{"error":"refused"}\n', 124, 'unavailable'],
    ['{"error":"refused"}\n', 0, 'unavailable'],
    ['{"error":"ref', 1, 'unavailable'],
    ['{"error":"access"}\n', 1, 'unavailable'],
    [`{"error":"refused"}\n${head}\n`, 1, 'unavailable'],
    [`${head}\n`, 1, 'unavailable'],
    ['', 1, 'unavailable'],
  ];
  for (const [stdout, code, expected] of cases) {
    const { run } = fakeRunner(({ program, args }) => {
      if (program === 'gh') return { stdout: token };
      if (args[0] === 'context') return { stdout: 'unix:///tmp/docker.sock' };
      if (args[2] === 'image') return { stdout: pinned };
      if (args[2] === 'volume') return { stdout: volume };
      if (args[2] !== 'run') return {};
      // A diagnosis never decides, whatever it says.
      return args.includes('-d') ? { stdout: keeper } : { stdout, code, stderr: '{"error":"refused"}' };
    });
    await assert.rejects(dockerPublisher(image, run)(publication), { code: expected }, `${code} ${stdout}`);
  }
});

test('a remote daemon never causes the login to be read', async () => {
  const remote = fakeRunner(() => ({ stdout: 'ssh://host' }));
  await assert.rejects(dockerPublisher(image, remote.run)(publication), { code: 'access' });
  assert.equal(remote.calls.length, 1);
  process.env['DOCKER_HOST'] = 'tcp://host:2375';
  const configured = fakeRunner(() => ({}));
  await assert.rejects(dockerPublisher(image, configured.run)(publication), { code: 'access' });
  assert.equal(configured.calls.length, 0);
});
