// デモ応答の案内で基本のイメージを数えるのは、作業環境を使わない依頼と、AI が候補から選ぶ依頼だけにすること。
import assert from 'node:assert/strict';
import test from 'node:test';
import { blank, demoNote, type Draft, draftNote, type Plan, sample, settle } from '@/features/create/draft';
import type { Catalog, ProjectPreview, TaskMode } from '@/lib/types';

/** 基本のイメージがデモ応答を返すのは trial だけ。sample と mock は、どちらの実行先でもデモ応答を返す。 */
const demo_environments = ['sample', 'mock'];
const catalogOf = (environments: string[], orchestrator = 'lead'): Catalog => ({
  projects: {
    stock: {
      environments,
      pages: [],
      source: '',
      branch: 'main',
      github: 'example/stock',
      pr_first: true,
      contexts: ['base'],
      backends: ['docker', 'trial'],
      source_paths: [],
      allowed_paths: [],
      max_files: 0,
      max_lines: 0,
    },
  },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: {
    docker: { kind: 'docker', demo: false, demo_environments },
    trial: { kind: 'docker', demo: true, demo_environments },
  },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator,
  manage: false,
  git_profiles: [],
});
/** 対象ごとに許可された作業環境から、確認した内容を作る。 */
const previewOf = (environments: Record<string, string[]>): ProjectPreview => {
  const names = Object.keys(environments);
  return {
    url: 'https://github.com/example/shop',
    commit: 'a'.repeat(40),
    digest: 'd',
    preview: 'p1',
    definition: {
      name: '店舗',
      context: { format: 'sacty-v1', path: '.' },
      base_environment: 'sacty-base',
      targets: Object.fromEntries(
        names.map((name) => [name, { repository: `https://github.com/example/shop-${name}` }]),
      ),
    },
    environments,
    pr_first: Object.fromEntries(names.map((name) => [name, `example/shop-${name}`])),
  };
};

interface Kind {
  mode: TaskMode;
  orchestrator?: string;
}
interface Case extends Kind {
  environments: string[];
  registered: boolean;
  backend?: string;
  environment?: string;
}
function planOf({ mode, orchestrator, environments, registered, ...rest }: Case): Plan {
  const draft: Draft = {
    ...blank(),
    project: registered ? 'shop' : 'stock',
    target: registered ? 'api' : '',
    mode,
    ...rest,
  };
  const preview = registered ? previewOf({ api: environments }) : undefined;
  const plan = settle(catalogOf(environments, orchestrator), draft, undefined, preview);
  assert.equal(plan.mode, mode);
  return plan;
}

const places = [false, true];
const development = ['auto', 'plan', 'quick'] as const;

test('AI が選ぶ工程のない依頼では、候補が複数でも、動かない基本のイメージを数えない', () => {
  const kinds: Kind[] = [
    { mode: 'inspect' },
    { mode: 'prepare' },
    ...development.map((mode) => ({ mode, orchestrator: '' })),
  ];
  for (const kind of kinds)
    for (const registered of places) {
      const simulated = planOf({ ...kind, registered, environments: ['sample', 'mock'] });
      assert.equal(simulated.demo, 'all', kind.mode);
      assert.match(demoNote(simulated), /デモ応答を使います/);
      const actual = planOf({ ...kind, registered, environments: ['node', 'go'], backend: 'trial' });
      assert.equal(actual.demo, 'none', kind.mode);
      assert.equal(demoNote(actual), '');
      // どの候補に決まるかで変わるときは、言い切らない。
      assert.equal(planOf({ ...kind, registered, environments: ['node', 'sample'] }).demo, 'some');
    }
});

test('AI が候補から選び得る依頼では、選ぶ工程が動く基本のイメージも数える', () => {
  const cases: [TaskMode, boolean][] = [
    ['ask', false],
    ['research', false],
    ...development.flatMap((mode) => places.map((registered): [TaskMode, boolean] => [mode, registered])),
  ];
  for (const [mode, registered] of cases) {
    assert.equal(planOf({ mode, registered, environments: ['sample', 'mock'] }).demo, 'some', mode);
    const actual = planOf({ mode, registered, environments: ['node', 'go'], backend: 'trial' });
    assert.equal(actual.demo, 'some', mode);
  }
});

test('候補が 1 件か指定したときはその作業環境だけ、使わないときは基本のイメージだけで決める', () => {
  for (const mode of ['plan', 'inspect'] as const) {
    for (const registered of places) {
      const demo = (change: Omit<Case, 'mode' | 'registered'>) => planOf({ mode, registered, ...change }).demo;
      assert.equal(demo({ environments: ['sample'] }), 'all');
      assert.equal(demo({ environments: ['node'], backend: 'trial' }), 'none');
      assert.equal(demo({ environments: ['node', 'sample'], environment: 'sample' }), 'all');
      assert.equal(demo({ environments: ['node', 'sample'], environment: 'node', backend: 'trial' }), 'none');
    }
    assert.equal(planOf({ mode, registered: false, environments: [] }).demo, 'none');
    assert.equal(planOf({ mode, registered: false, environments: [], backend: 'trial' }).demo, 'all');
  }
});

test('作業対象が決まらない間は、候補が複数ある対象があるときだけ、選ぶ工程を数える', () => {
  const undecided = (environments: Record<string, string[]>, orchestrator?: string) =>
    settle(
      catalogOf([], orchestrator),
      { ...blank(), project: 'shop', mode: 'plan' },
      undefined,
      previewOf(environments),
    );
  // 対象ごとの候補は 1 件なので、どちらの対象に決まっても選ぶ工程はない。
  assert.equal(undecided({ api: ['sample'], web: ['mock'] }).demo, 'all');
  assert.equal(undecided({ api: ['sample', 'mock'], web: ['mock'] }).demo, 'some');
  assert.equal(undecided({ api: ['sample', 'mock'], web: ['mock'] }, '').demo, 'all');

  // デモ応答だけになる対象は、PR を作る対象に挙げない。
  const drafts = (orchestrator?: string) =>
    Object.keys(
      undecided({ api: ['sample', 'mock'], web: ['node', 'go'] }, orchestrator).registered?.drafts ?? {},
    );
  assert.deepEqual(drafts(), ['api', 'web']);
  assert.deepEqual(drafts(''), ['web']);
});

test('統括のない構成では、動かない基本のイメージを理由に、PR を作らないことがあるとは言わない', () => {
  const note = (environments: string[], backend: string, orchestrator?: string) =>
    draftNote(
      catalogOf(environments, orchestrator),
      planOf({ mode: 'plan', registered: false, environments, backend, orchestrator }),
    );
  assert.match(note(['node', 'go'], 'trial', ''), /ドラフト PR を自動で作成します/);
  assert.doesNotMatch(note(['node', 'go'], 'trial', ''), /デモ応答/);
  assert.match(note(['node', 'go'], 'trial'), /自動では作成しないことがあります/);
  assert.equal(note(['sample', 'mock'], 'docker', ''), '');
});

test('在庫表示の見本が使う実行先は、統括の有無で変えない', () => {
  for (const orchestrator of ['lead', '']) {
    const settings = catalogOf(['sample', 'mock'], orchestrator);
    const example = sample(settings);
    assert.ok(example);
    assert.deepEqual([example.backend, settle(settings, example).demo], ['trial', 'all']);
    assert.equal(sample(catalogOf(['node', 'go'], orchestrator)), null);
  }
});
