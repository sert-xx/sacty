// Which scenarios the smoke test runs. It starts no browser and no container.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageTools } from './smoke/page.mjs';
import { scenarios, select } from './smoke/scenarios.mjs';
import { kinds, taskSteps } from './smoke/tasks.mjs';
// CI names only this file, so the tests of the environment and the language run as a part of it.
import './smoke/environment.test.mjs';
import './smoke/language.test.mjs';

const names = (...args) => select(args).map(({ run }) => run.name);
const all = scenarios.map(({ run }) => run.name);

test('a part runs after everything that it builds on', () => {
  assert.deepEqual(names('--from', 'repair'), ['connect', 'delivery', ...all.slice(all.indexOf('repair'))]);
  assert.deepEqual(names('--from=repair', '--to=proposal'), ['connect', 'delivery', 'repair', 'proposal']);
  assert.deepEqual(names('--from=sources', '--to=sources'), ['connect', 'delivery', 'consult', 'sources']);
  assert.deepEqual(names('--from=list', '--to=list'), ['connect', 'delivery', 'examples', 'list']);
  assert.deepEqual(names('--to', 'boundaries'), ['connect', 'boundaries']);
});

test('a scenario only uses the results of earlier ones that it needs', () => {
  for (const [index, { run, needs, input }] of scenarios.entries()) {
    for (const name of needs) assert(all.slice(0, index).includes(name), `${run.name} needs ${name}`);
    const results = new Proxy(
      {},
      {
        get(_target, name) {
          assert(needs.includes(name), `${run.name} uses ${name}`);
          return {};
        },
      },
    );
    input?.(results);
  }
});

test('without a choice the browser decides the language, and only what a page sends is noted', async (t) => {
  t.after(() => {
    delete globalThis.window;
    delete globalThis.location;
  });
  const asked = [];
  const fetch = async (path) => asked.push(path);
  const page = { fetch, navigator: { languages: [] } };
  globalThis.window = page;
  globalThis.location = { href: 'http://127.0.0.1/' };
  const tools = pageTools();
  const preferred = (...languages) => {
    page.navigator.languages = languages;
    return tools.preferred();
  };
  assert.equal(preferred('ja-JP', 'en'), 'ja');
  assert.equal(preferred('fr', 'en-GB', 'ja'), 'en');
  assert.equal(preferred('fr'), 'en');

  tools.watchWrites();
  await page.fetch('/api/tasks');
  await page.fetch('/api/tasks', { method: 'POST', body: '{"mode":"ask"}' });
  assert.deepEqual(tools.restore(), [{ path: '/api/tasks', body: { mode: 'ask' } }]);
  assert.equal(page.fetch, fetch);
  assert.deepEqual(asked, ['/api/tasks', '/api/tasks']);
});

test('a request chooses its project before the kind and the sources that depend on it', async () => {
  const chosen = [];
  const skip = async () => {};
  const ui = {
    ...{ click: skip, fill: skip, heading: skip, unfold: skip, until: skip },
    toggle: async (name) => chosen.push(name),
    choose: async (name, value) => chosen.push(`${name} ${value}`),
    task: async () => 'task',
  };
  const { request } = taskSteps({ ui });
  assert.equal(await request({ kind: 'plan', sources: ['task@1'], text: 'text' }), 'task');
  assert.deepEqual(chosen.splice(0), ['プロジェクト stock', kinds.plan, '参照する成果を追加 task@1']);
  await request({ project: 'warehouse', text: 'text' });
  assert.deepEqual(chosen, ['プロジェクト warehouse']);
});

test('a mistake in the arguments never selects another part', () => {
  assert.throws(() => select(['--from', 'unknown']), /「unknown」というシナリオはありません/);
  assert.throws(() => select(['--to=']), /「」というシナリオはありません/);
  assert.throws(() => select(['--from', 'list', '--to', 'repair']), /より前のシナリオです/);
  assert.throws(() => select(['repair']), { code: 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL' });
  assert.throws(() => select(['--only', 'repair']), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' });
});
