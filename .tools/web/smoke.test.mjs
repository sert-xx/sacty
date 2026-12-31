// Which scenarios the smoke test runs. It starts no browser and no container.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { scenarios, select } from './smoke/scenarios.mjs';
import { openProjects } from './smoke/tasks.mjs';

const names = (...args) => select(args).map(({ run }) => run.name);
const all = [
  'connect',
  'boundaries',
  'contexts',
  'mistakes',
  'delivery',
  'correction',
  'consult',
  'sources',
  'page',
  'inspection',
  'questions',
  'repair',
  'proposal',
  'preparation',
  'examples',
  'knowledge',
  'decision',
  'list',
  'reconnect',
];

test('without an argument, every scenario runs in its order', () => {
  assert.deepEqual(names(), all);
});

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

// Several scripts share this entry. A new name in the page would otherwise only show in a browser.
test('the entry to the rules of a project has the names that the page gives it', async () => {
  const source = new URL('../../apps/web/src/features/contexts/index.tsx', import.meta.url);
  const page = readFileSync(source, 'utf8');
  const wanted = [];
  const note = async (name) => {
    wanted.push(name);
  };
  await openProjects({ click: note, dialog: note });
  assert.equal(wanted.length, 2);
  for (const name of wanted) assert(page.includes(`>${name}<`), `画面に「${name}」がありません。`);
});

test('a mistake in the arguments never selects another part', () => {
  assert.throws(() => select(['--from', 'unknown']), /「unknown」というシナリオはありません/);
  assert.throws(() => select(['--to=']), /「」というシナリオはありません/);
  assert.throws(() => select(['--from', 'list', '--to', 'repair']), /より前のシナリオです/);
  assert.throws(() => select(['repair']), { code: 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL' });
  assert.throws(() => select(['--only', 'repair']), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' });
});
