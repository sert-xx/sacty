import assert from 'node:assert/strict';
import test from 'node:test';
import { linkedDocuments, type ServiceCommand } from '@sacty/contracts/services';
import { actions } from '@sacty/domain/task';
import { serviceChoices, checkCommands } from '@sacty/domain/services';
import { step } from '../../src/engine/step.js';
import { captureServices } from '../../src/operations/links.js';
import { newTask } from '../support.js';
import { configured, createWorld, unused } from './step-support.js';

const url = 'https://sample.atlassian.net';
const request = '新しいページを作成してください。\n' + url + '/wiki/spaces/A/pages/7/Home';
const input = { ...newTask().input, request };
const command: ServiceCommand = {
  service: 'wiki',
  target: '7',
  action: 'create_child',
  instruction: '新しいページを作成してください',
  title: '案内',
  before: '',
  text: '内容',
};
function settings() {
  const config = configured();
  config.confluence = {
    wiki: { url, projects: ['stock'], token: 'env:EXAMPLE', email: 'owner@example.com', link_write: true },
  };
  config.jira = {
    tickets: { url, edition: 'cloud', projects: ['stock'], token: 'env:JIRA', spaces: ['STOCK'] },
  };
  return config;
}

test('the browser, ticket intake and worker see the same distinct services on a shared host', () => {
  const choices = serviceChoices(settings());
  assert.doesNotMatch(JSON.stringify(choices), /EXAMPLE|env:|owner@/);
  const links = linkedDocuments(
    [
      request,
      url + '/wiki/pages/viewpage.action?pageId=7',
      url + '/browse/STOCK-9。',
      url + '/browse/DENIED-1',
      'https://sample.atlassian.net.invalid/browse/STOCK-11',
      'https://user@sample.atlassian.net/browse/STOCK-12',
    ].join(' '),
    choices,
    'stock',
  );
  assert.deepEqual(
    links.map((l) => [l.choice.name, l.id]),
    [
      ['wiki', '7'],
      ['tickets', 'STOCK-9'],
    ],
  );
  assert.deepEqual(linkedDocuments(request, choices, 'elsewhere'), []);
  assert.deepEqual(linkedDocuments(request, [...choices, ...choices], 'stock'), []);
});
test('a Japanese request can connect two URLs to the sentence without spaces', () => {
  const body = url + '/browse/STOCK-9を参照し' + url + '/wiki/spaces/A/pages/7の下に作成してください。';
  const choices = serviceChoices(settings());
  assert.deepEqual(
    linkedDocuments(body, choices, 'stock').map((l) => l.id),
    ['STOCK-9', '7'],
  );
  assert.equal(linkedDocuments(url + '/browse/STOCK-9xを参照', choices, 'stock').length, 0);
  checkCommands(
    [{ ...command, instruction: body }],
    [{ name: 'wiki', provider: 'confluence', write: true, documents: [] }],
    body,
  );
});
async function setup() {
  const world = createWorld(),
    config = settings();
  world.outside.settings = async () => ({ config, revision: 0 });
  let writes = 0;
  world.deps.wiki = {
    read: async () => ({ title: '親', body: '<p>資料</p>', version: '2' }),
    apply: async (_site, action, version) => {
      assert.deepEqual(action, command);
      assert.equal(version, '2');
      const sending = await world.current();
      assert.equal(sending.service_work?.effects?.[0].status, 'sending');
      assert.deepEqual(actions(sending), []);
      writes++;
      return url + '/wiki/pages/viewpage.action?pageId=8';
    },
  };
  const choice = serviceChoices(config).find((c) => c.name === 'wiki')!;
  const grant = { name: 'wiki', binding: choice.binding, write: true };
  const work = await captureServices(world.deps, config, input, [grant]);
  return { world, config, work, grant, writes: () => writes };
}
test('only explicit manual, bound choices allow linked writes', async () => {
  const { world, config, work, grant } = await setup();
  await assert.rejects(captureServices(world.deps, config, { ...input, mode: 'research' }, [grant]));
  await assert.rejects(captureServices(world.deps, config, { ...input, request: 'no link' }, [grant]));
  await assert.rejects(captureServices(world.deps, config, input, [{ ...grant, binding: 'old' }]));
  assert.throws(() => checkCommands([command], undefined, request));
  assert.throws(() => checkCommands([command], work.sources, '参考資料'));
  assert.throws(() =>
    checkCommands([{ ...command, instruction: request.split('\n')[1] }], work.sources, request),
  );
  assert.throws(() => checkCommands([command, command], work.sources, request));
  assert.throws(() => checkCommands([{ ...command, service: 'tickets' }], work.sources, request));
  assert.throws(() =>
    checkCommands(
      [command],
      work.sources.map((s) => ({ ...s, write: false })),
      request,
    ),
  );
  checkCommands([{ ...command, target: '89' }], work.sources, request);
});
test('a committed claim precedes one external write; only a verified result completes the task', async () => {
  const { world, work, writes } = await setup();
  await world.keep({ input, service_work: { ...work, closed: true, effects: [{ command, status: 'ready' }] } });
  assert.equal(await step(world.deps, 'task', 1), 'stored');
  const task = await world.current();
  assert.equal(task.state, 'delivered', JSON.stringify(task.problem));
  assert.equal(task.service_work?.effects?.[0].status, 'applied');
  assert.equal(await step(world.deps, 'task', 1), 'idle');
  assert.equal(writes(), 1);
});
test('a Jira grant allows one instructed comment, within the configured project and current edition only', async () => {
  for (const scenario of ['ok', 'outside', 'changed']) {
    const { config, world } = await setup();
    config.jira!.tickets.link_write = true;
    const choice = serviceChoices(config).find((s) => s.provider === 'jira')!;
    const grant = { name: choice.name, binding: choice.binding, write: true };
    const comments: string[] = [];
    let version = 1;
    world.deps.jira = {
      async read(_site, key) {
        return {
          id: '99',
          key,
          url: url + '/browse/' + key,
          title: 'sample',
          request: 'body',
          updated: version,
          author: 'tester',
          criteria: [],
        };
      },
      async post(_site, id, text) {
        comments.push(id + ' ' + text);
      },
      actor: unused,
      find: unused,
      search: unused,
    };
    const instruction = 'コメントを追加してください';
    const written = { ...input, request: instruction + ' ' + url + '/browse/STOCK-9' };
    const work = await captureServices(world.deps, config, written, [grant]);
    const reply: ServiceCommand = {
      ...command,
      service: 'tickets',
      action: 'comment',
      title: '',
      instruction,
      target: scenario === 'outside' ? 'OTHER-9' : 'STOCK-9',
    };
    await world.keep({
      input: written,
      service_work: { ...work, closed: true, effects: [{ command: reply, status: 'ready' }] },
    });
    if (scenario === 'changed') version++;
    await step(world.deps, 'task', 1);
    assert.equal((await world.current()).state, scenario === 'ok' ? 'delivered' : 'blocked');
    assert.deepEqual(comments, scenario === 'ok' ? ['99 内容'] : []);
  }
});

test('withdrawal, restart and a lost reply never resend', async () => {
  for (const cause of ['revoked', 'restart', 'lost']) {
    const { world, config, work, writes } = await setup();
    await world.keep({
      input,
      service_work: {
        ...work,
        closed: true,
        effects: [{ command, status: cause === 'restart' ? 'sending' : 'ready' }],
      },
    });
    if (cause === 'revoked') delete config.confluence;
    if (cause === 'lost')
      world.deps.wiki = {
        read: unused,
        apply: async () => {
          throw new Error('lost');
        },
      };
    await step(world.deps, 'task', 1);
    const task = await world.current();
    assert.equal(task.state, 'blocked');
    assert.deepEqual(actions(task), ['cancel']);
    assert.equal(task.service_work?.effects?.[0].status, cause === 'revoked' ? 'refused' : 'unknown');
    assert.equal(await step(world.deps, 'task', 1), 'idle');
    assert.equal(writes(), 0);
  }
});
