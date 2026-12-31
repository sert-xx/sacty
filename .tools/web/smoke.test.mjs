// Which scenarios the smoke test runs. It starts no browser and no container.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { folds, groups } from './smoke/list.mjs';
import { scenarios, select } from './smoke/scenarios.mjs';
import { kinds, openProjects, taskSteps } from './smoke/tasks.mjs';

const source = (path) => readFileSync(new URL('../../apps/web/src/features/' + path, import.meta.url), 'utf8');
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
  const page = source('contexts/index.tsx');
  const wanted = [];
  const note = async (name) => {
    wanted.push(name);
  };
  await openProjects({ click: note, dialog: note });
  assert.equal(wanted.length, 2);
  for (const name of wanted) assert(page.includes(`>${name}<`), `画面に「${name}」がありません。`);
});

test('the steps of a request have the names that the page gives them', async () => {
  const files = ['draft.ts', 'index.tsx', 'kind-field.tsx', 'sources.tsx'].map((name) => 'create/' + name);
  const page = [...files, 'detail/progress.tsx', 'shell/task-list.tsx', 'shell/workspace.tsx']
    .map(source)
    .join('\n');
  const wanted = new Set();
  const note = async (name) => {
    wanted.add(name);
  };
  const ui = { click: note, toggle: note, choose: note, fill: note, unfold: note, heading: note };
  const steps = taskSteps({ ui: { ...ui, read: async () => [] } });
  await steps.begin();
  await steps.derive('この成果から依頼');
  const rest = { project: 'stock', sources: ['task@1'], text: 'text', title: 'title', context: 'shared' };
  for (const kind of ['ask', 'plan', 'quick']) await steps.compose({ ...rest, kind, criteria: 'criterion' });
  await steps.leave();
  await steps.stages();
  assert(wanted.size > 10, '手順の名前を集められていません。');
  for (const name of wanted) assert(page.includes(name), `画面に「${name}」がありません。`);
});

test('the groups of the list have the names and the order that the page gives them', () => {
  const block = /^export const groupNames[\s\S]*?^\};/m.exec(source('shell/standing.ts'))?.[0] ?? '';
  const named = [...block.matchAll(/^ {2}(\w+): '([^']+)',$/gm)].map(([, group, name]) => [group, name]);
  assert.deepEqual(Object.entries(groups), named);
});

test('what a narrow page folds has the names that the page gives it', () => {
  // A part of the name is only for screen readers, in an element of its own.
  const list = source('shell/task-list.tsx').replace(/<\/?span[^>]*>|\s+/g, '');
  assert(list.includes(folds.conditions));
  assert(source('actions/index.tsx').includes(folds.operations));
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
