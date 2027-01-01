import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewTask } from '@/features/create';
import {
  blank,
  changeProject,
  check,
  type Draft,
  droppedNote,
  environmentOptions,
  isOutdated,
  settle,
  targetField,
  toInput,
} from '@/features/create/draft';
import { PlaceFields } from '@/features/create/place-fields';
import { RunFields } from '@/features/create/run-fields';
import { imageLabel, runChanges, type RunChoice, type RunImage } from '@/features/create/runs';
import { UnfinishedStore } from '@/features/create/unfinished';
import { advance, compare, type Confirmation, type Shown, shownOf } from '@/features/create/use-shown';
import { type Api, ApiError } from '@/lib/api';
import { setLanguage } from '@/lib/locale';
import type { Catalog, CatalogProject, ProjectPreview } from '@/lib/types';

afterEach(() => setLanguage('ja'));

const image = (name: string, tag = '1', change: Partial<RunImage> = {}): RunImage => ({
  name,
  tag,
  preview: `${name}:${tag}`,
  ...change,
});
/** サーバーと同じく、全体の確認値は、基本のイメージと候補の順とイメージで変わる。 */
const choice = (
  environments: Record<string, RunImage> = {},
  missing?: Record<string, string>,
  base: RunImage | undefined = image('base'),
): RunChoice => ({
  preview: ['all', base?.preview, ...Object.values(environments).map(({ preview }) => preview)].join('/'),
  environments,
  ...(base && { base }),
  ...(missing && { missing }),
});
const refused: RunChoice = { problem: '共有の作業場所が必要です' };

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  preview: 'p1',
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: 'example/stock',
  contexts: ['base'],
  backends: ['docker', 'edge'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});
const node = image('node', '22');
const python = image('python', '3', { digest: 'abcdef123456' });
const equipped = (change: Partial<CatalogProject> = {}) =>
  project({
    environments: ['node', 'python'],
    runs: { docker: choice({ node, python }), edge: choice({ python }, { node: 'edge 用の登録がありません' }) },
    ...change,
  });
const catalogOf = (stock: CatalogProject, change: Partial<Catalog> = {}): Catalog => ({
  projects: {
    stock,
    memo: project({ source: 'notes', github: '', runs: { docker: choice(), edge: choice() } }),
  },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: { docker: { kind: 'docker', demo: false }, edge: { kind: 'kubernetes', demo: false } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
  ...change,
});
const catalog = catalogOf(equipped());

const api = { repository: 'https://github.com/example/shop-api' };
const web = { repository: 'https://github.com/example/shop-web' };
const shop = (change: Partial<ProjectPreview> = {}): ProjectPreview => ({
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p1',
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: { api, web },
  },
  environments: { api: ['node', 'python'], web: ['python'] },
  runs: { docker: choice({}, undefined, image('talk')), edge: choice({}, undefined, image('talk')) },
  target_runs: {
    api: { docker: choice({ node, python }), edge: refused },
    web: { docker: choice({ python }), edge: choice({ python }) },
  },
  ...change,
});

const draft = (change: Partial<Draft> = {}): Draft => ({
  ...blank(),
  project: 'stock',
  request: '直す',
  ...change,
});
const plan = (change: Partial<Draft> = {}, settings = catalog, preview?: ProjectPreview) => {
  const value = draft(change);
  const settled = settle(settings, value, undefined, preview);
  return { plan: settled, problem: check(value, settled), sent: toInput(settings, value, settled), value };
};
const onShop = (change: Partial<Draft>, preview = shop(), settings = catalog) =>
  plan({ project: 'shop', ...change }, settings, preview);

test('自動・指定・基本のそれぞれで、見せたものの確認値だけを送り、環境の名前は指定したときだけ付ける', () => {
  const run = ({ sent }: ReturnType<typeof plan>) => [sent.environment, sent.run];
  const whole = catalog.projects.stock.runs?.docker.preview;
  assert.ok(whole);
  assert.deepEqual(run(plan()), [undefined, whole]);
  assert.deepEqual(run(plan({ environment: 'node' })), ['node', node.preview]);
  assert.deepEqual(run(plan({ project: 'memo' })), [undefined, 'base:1']);
  assert.deepEqual(run(plan({ mode: 'prepare', environment: 'python' })), ['python', python.preview]);
  assert.equal(plan({ source: 'issue', issue: '7', environment: 'node' }).sent.run, node.preview);

  // 登録したプロジェクトの相談は、対象があっても基本のイメージで動く。
  assert.deepEqual(run(onShop({})), [undefined, 'talk:1']);
  assert.deepEqual(run(onShop({ target: 'api', environment: 'node' })), [undefined, 'base:1']);
  const developing = { mode: 'plan', target: 'api' };
  assert.deepEqual(run(onShop(developing)), [undefined, whole]);
  assert.deepEqual(run(onShop({ ...developing, environment: 'node' })), ['node', node.preview]);
  // 基本のイメージを示せない実行先では、全体の確認値を送る。
  const unnamed = { ...choice(), base: undefined };
  const settings = catalogOf(project({ runs: { docker: unnamed, edge: choice() } }));
  assert.equal(plan({}, settings).sent.run, unnamed.preview);
});

test('実行先ごとの内容を返さない前の版では、候補も送る内容も変えない', () => {
  const old = catalogOf(equipped({ runs: undefined }));
  const chosen = plan({ environment: 'node', backend: 'edge' }, old);
  assert.deepEqual([chosen.plan.environments, chosen.problem], [['node', 'python'], null]);
  assert.ok(!('run' in chosen.sent));
  assert.deepEqual(environmentOptions(old, chosen.plan)[1], ['node', 'node']);
  const preview = shop({ runs: undefined, target_runs: undefined });
  const registered = onShop({ mode: 'plan', target: 'api', backend: 'edge' }, preview);
  assert.equal(registered.problem, null);
  assert.ok(!('run' in registered.sent));
  // 返し始めただけでは、変わったと言わない。
  assert.deepEqual(runChanges(plan({}, old).plan.run, plan().plan.run), []);
});

test('実行先を替えて使えなくなった作業環境は、自動に戻さず、理由を示して選び直しを待つ', () => {
  const lost = plan({ environment: 'node', backend: 'edge' });
  assert.deepEqual([lost.plan.environment, lost.problem?.field], ['node', 'environment']);
  assert.match(lost.problem?.message ?? '', /作業環境 node は、今は使えません.*edge 用の登録がありません/);
  assert.deepEqual(environmentOptions(catalog, lost.plan), [
    ['node', 'node（今は使えません）'],
    ['', '自動選択'],
    ['python', 'python · python:3 · sha256:abcdef123456…'],
  ]);
  assert.equal(plan({ environment: 'python', backend: 'edge' }).problem, null);
});

test('受け付けない実行先と、使える作業環境のない実行先では、別の実行先に替えずに止める', () => {
  const blocked = onShop({ mode: 'plan', target: 'api', backend: 'edge' });
  assert.equal(blocked.problem?.field, 'backend');
  assert.match(blocked.problem?.message ?? '', /実行先 edge では.*共有の作業場所が必要です/);
  // 同じ実行先でも、対象か種類が違えば受け付けられる。
  assert.equal(onShop({ mode: 'plan', target: 'web', backend: 'edge' }).problem, null);
  assert.equal(onShop({ backend: 'edge' }).problem, null);

  const none = choice({}, { node: '未登録', python: '未登録' });
  const empty = catalogOf(equipped({ runs: { docker: none, edge: choice({ python }) } }));
  assert.match(plan({}, empty).problem?.message ?? '', /docker で使える作業環境がありません/);
  assert.equal(plan({}, empty).plan.backend, 'docker');
  const closed = catalogOf(equipped({ backends: [], runs: {} }));
  assert.match(plan({}, closed).problem?.message ?? '', /使える実行先がない/);
});

test('基本のイメージを示せない実行先では、登録したプロジェクトの相談だけを送る前に止める', () => {
  const unnamed = (environments: Record<string, RunImage> = {}): RunChoice => ({
    ...choice(environments),
    base: undefined,
  });
  const preview = shop({
    runs: { docker: unnamed(), edge: choice() },
    target_runs: { api: { docker: unnamed({ node, python }), edge: refused } },
  });
  const asking = onShop({}, preview);
  assert.equal(asking.problem?.field, 'backend');
  assert.match(asking.problem?.message ?? '', /実行先 docker では、基本のイメージの内容を設定から確認できない/);
  assert.equal(onShop({ backend: 'edge' }, preview).problem, null);
  assert.match(fields({ project: 'shop' }, catalog, preview), /<option value="docker">[^<]*（使えません）</);

  // 候補が 1 つに決まるかはコードによるので、開発は止めずに知らせる。
  const developing = { project: 'shop', mode: 'plan', target: 'api' };
  assert.equal(onShop(developing, preview).problem, null);
  assert.match(
    fields(developing, catalog, preview),
    /候補が複数残ると、この実行先では受付を断られることがあります/,
  );
  assert.equal(onShop({ ...developing, environment: 'node' }, preview).problem, null);
  // 運用設定に直接書いたプロジェクトは、今までどおり受け付けられる。
  const direct = catalogOf(project({ runs: { docker: unnamed(), edge: choice() } }));
  assert.equal(plan({}, direct).problem, null);
  // 候補をすべて固定していても、選ぶ工程のイメージが分からなければ、固定済みとは書かない。
  const pinned = { python, tools: image('tools', '1', { digest: '123456abcdef' }) };
  const names = Object.keys(pinned);
  const fixed = (docker: RunChoice) =>
    fields({}, catalogOf(project({ environments: names, runs: { docker } })));
  assert.doesNotMatch(fixed(unnamed(pinned)), /内容まで固定しています/);
  assert.match(fixed(choice(pinned, undefined, python)), /内容まで固定しています/);
});

test('確認した後に加わった実行先では、イメージを見せる前に送らず、読み直す', () => {
  const settings = catalogOf(equipped(), {
    backends: { ...catalog.backends, fresh: { kind: 'docker', demo: false } },
  });
  const unread = onShop({ backend: 'fresh' }, shop(), settings);
  assert.deepEqual(
    [unread.problem?.field, unread.problem?.reread, unread.problem?.outdated],
    ['backend', true, true],
  );
  assert.ok(!('run' in unread.sent));
});

/** 画面が比べるもの。 */
const shown = (change: Partial<Draft> = {}, settings = catalog, preview?: ProjectPreview): Shown => {
  const settled = plan(change, settings, preview).plan;
  const found = shownOf(settings, settled.project, preview, settled.run);
  assert.ok(found);
  return found;
};
const start = (first: Shown): Confirmation => advance({ shown: null, changes: [], reading: '' }, first, true);
/** 画面の裏で読み直した後の設定。 */
const updated = catalogOf;

test('既定の実行先、候補、イメージが裏で替わったら 1 度止めて示し、確かめた後は今の確認値で送る', () => {
  const node24 = image('node', '24');
  const renewed = equipped({ runs: { docker: choice({ node: node24, python }), edge: choice({ python }) } });
  const narrowed = equipped({
    environments: ['python'],
    runs: { docker: choice({ python }), edge: choice({ python }) },
  });
  const rebased = equipped({ runs: { docker: choice({ node, python }, undefined, image('base', '2')) } });
  const cases: [Catalog, Partial<Draft>, RegExp][] = [
    [updated(equipped(), { backend: 'edge' }), {}, /既定の実行先が docker から edge に変わりました/],
    [updated(renewed), {}, /作業環境 node のイメージが node:22 から node:24 に変わりました/],
    [updated(renewed), { environment: 'node' }, /作業環境 node のイメージが node:22 から node:24/],
    [updated(narrowed), {}, /自動選択の候補が python に変わりました/],
    [updated(narrowed), { environment: 'node' }, /作業環境 node は、実行先 docker では使えなくなりました/],
    [updated(rebased), {}, /基本のイメージが base:1 から base:2 に変わりました/],
  ];
  for (const [settings, change, told] of cases) {
    const first = start(shown(change));
    const now = shown(change, settings);
    // 裏で読み直しただけでは、見せたことにしない。
    assert.equal(advance(first, now, true), first);
    const stopped = compare(first, now, true);
    assert.match(stopped.changes.join(), told);
    assert.equal(stopped.changes.length, 1);
    assert.equal(compare(stopped, now, true), stopped);
    // 断られた後は、押し直す前に示す。
    assert.match(advance({ ...first, reading: 'read' }, now, true).changes.join(), told);
  }
  assert.equal(plan({}, updated(renewed)).sent.run, renewed.runs?.docker.preview);
});

test('関係のない作業環境とほかの実行先の変更、人の選び直しでは止めない', () => {
  const python4 = image('python', '4');
  const other = updated(
    equipped({ runs: { docker: choice({ node, python: python4 }), edge: choice({ python: python4 }) } }),
  );
  const chosen = start(shown({ environment: 'node' }));
  assert.equal(compare(chosen, shown({ environment: 'node' }, other), true), chosen);
  // 既定の実行先が替わっても、名前で選んだ実行先は変わらない。
  const explicit = start(shown({ backend: 'docker' }));
  const moved = updated(equipped(), { backend: 'edge' });
  assert.equal(compare(explicit, shown({ backend: 'docker' }, moved), true), explicit);

  // 選び直した内容は、その時に見せたものになる。
  const picked = advance(chosen, shown({ environment: 'python' }), true);
  assert.deepEqual([picked.changes, picked.shown?.run?.environment], [[], 'python']);
  assert.equal(compare(picked, shown({ environment: 'python' }), true), picked);
});

test('登録したプロジェクトでも、定義が同じままイメージだけが替わったことを示し、対象が決まらない間も忘れない', () => {
  const change = { project: 'shop', mode: 'plan', target: 'api' };
  const first = start(shown(change, catalog, shop()));
  const runs = { docker: choice({ node: image('node', '24'), python }), edge: refused };
  const now = shown(change, catalog, shop({ target_runs: { api: runs } }));
  assert.match(compare(first, now, true).changes.join(), /node:22 から node:24/);

  const open = shown({ project: 'shop', mode: 'plan' }, catalog, shop());
  assert.equal(open.run, undefined);
  assert.equal(advance(first, open, true), first);
  // 種類を替えて基本のイメージで動くようになるのは、人の選び直しで、設定の変更ではない。
  const asking = advance(first, shown({ ...change, mode: 'ask' }, catalog, shop()), true);
  assert.deepEqual([asking.changes, asking.shown?.run?.use], [[], 'base']);
});

test('サーバーの 409 を更新による断りと見分け、登録できたか分からない依頼は前の確認値と同じ key で送り直す', () => {
  const message =
    '実行先、作業環境の候補、またはイメージが、確認した後に更新されました。内容を確認し直してから依頼してください';
  assert.equal(isOutdated(new ApiError(409, message)), true);
  const store = new UnfinishedStore();
  const { id } = store.fresh({ refs: [], project: 'stock', mode: '' });
  const first = store.begin(id, plan().sent);
  store.fail(id, false);
  const again = store.begin(id, plan({}, updated(equipped(), { backend: 'edge' })).sent);
  assert.deepEqual([again.key, again.input], [first.key, first.input]);
});

test('プロジェクトを替えたら、指定した作業環境と実行先が既定に戻ったことを知らせる', () => {
  const before = draft({ environment: 'node', backend: 'edge' });
  assert.match(droppedNote(before, changeProject(before, 'memo')), /作業環境、実行先は引き継いでいません/);
  setLanguage('en');
  assert.match(droppedNote(before, changeProject(before, 'memo')), /project: environment, backend\. Enter/);
});

test('イメージの名前には、設定が固定した digest だけを添える', () => {
  assert.equal(imageLabel(node), 'node:22');
  assert.equal(imageLabel(python), 'python:3 · sha256:abcdef123456…');
  assert.equal(imageLabel({ digest: 'abcdef123456', preview: 'x' }), 'sha256:abcdef123456…');
  assert.equal(imageLabel({ preview: 'x' }), '名前を示せないイメージ');
});

const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const mark = (name: string) => ({ id: name, name, invalid: false, describedBy: undefined });
const fields = (change: Partial<Draft>, settings = catalog, preview?: ProjectPreview): string => {
  const { plan: settled, value } = plan(change, settings, preview);
  const common = { catalog: settings, plan: settled, preview, mark };
  return [
    createElement(PlaceFields, {
      ...common,
      target: targetField(value, settled),
      child: false,
      checking: false,
      dropped: '',
      onProject: () => {},
      onTarget: () => {},
    }),
    createElement(RunFields, {
      ...common,
      draft: value,
      pending: false,
      noteId: 'run',
      onChange: () => {},
    }),
  ]
    .map((element) => renderToStaticMarkup(element))
    .join('');
};

test('作業対象と、自動・指定・基本のどれで動くかを、選べないときも見える所に示す', () => {
  const automatic = fields({});
  assert.match(automatic, /リポジトリ（作業対象）<\/dt><dd[^>]*>サービス側のローカル Git · main</);
  assert.match(automatic, /作業環境（イメージ）<\/label><select[^>]*name="environment"/);
  assert.match(automatic, /<option value="" selected="">自動選択<.*node · node:22</);
  assert.match(automatic, /候補 2 件（node: node:22、python: python:3 · sha256:abcdef123456…）/);
  assert.match(automatic, /<option value="" selected="">既定 · docker</i);
  // 固定していないイメージがあれば、固定済みとは書かない。
  assert.match(automatic, /digest のないイメージは、.*実際の内容は受付後に固定します/);
  assert.doesNotMatch(automatic, /イメージの内容まで固定しています/);

  const named = fields({ environment: 'python' });
  assert.match(
    named,
    /<option value="python" selected="">.*指定した作業環境だけを使います.*内容まで固定しています/,
  );
  const notes = fields({ project: 'memo' });
  assert.match(notes, /なし（資料だけを使います）.*使いません（基本のイメージ base:1）/);
  assert.doesNotMatch(notes, /name="(?:target|environment)"/);

  const asking = fields({ project: 'shop', environment: 'node' }, catalog, shop());
  assert.match(asking, /<select[^>]*name="target".*作業先なし.*使いません（基本のイメージ talk:1）/);
  assert.match(asking, /指定した作業環境 node は、この種類の依頼では使わず、送りません/);
  const open = fields({ project: 'shop', mode: 'plan' }, catalog, shop());
  assert.match(open, /作業対象が決まると表示します/);
  const blocked = fields({ project: 'shop', mode: 'plan', target: 'api', backend: 'edge' }, catalog, shop());
  assert.match(
    blocked,
    /<option value="edge" selected="">[^<]*（使えません）.*実行先 edge では、この依頼を受け付けません/,
  );
  assert.match(fields({ backend: 'edge' }), /<summary[^>]*>この実行先で使えない作業環境 1 件<.*edge 用の登録/);
});

test('英語では案内を訳し、登録名、イメージ、サーバーの理由はそのまま示す', () => {
  setLanguage('en');
  const html = fields({ environment: 'python' });
  assert.match(html, /Repository<.*Environment \(image\)<.*Backend<.*Only the environment you chose is used/);
  assert.match(html, /python:3 · sha256:abcdef123456…/);
  const memo = fields({ project: 'memo' });
  assert.match(memo, /None \(only documents are used\).*Not used \(base image base:1\)/);
  assert.doesNotMatch(memo, japanese);
  const blocked = fields({ project: 'shop', mode: 'plan', target: 'api', backend: 'edge' }, catalog, shop());
  assert.match(blocked, /Backend edge does not accept this task\..*共有の作業場所が必要です/);

  // 示した後に言語を切り替えても、同じ変更点を読める。
  const moved = shown({}, updated(equipped(), { backend: 'edge' }));
  const { compared } = compare(start(shown()), moved, true);
  assert.ok(compared);
  const [before, after] = compared;
  assert.deepEqual(runChanges(before.run, after.run), ['The default backend changed from docker to edge']);
});

test('依頼の画面では、作業環境と実行先を閉じた欄に入れず、送信より前に出す', () => {
  const unused = () => Promise.reject(new Error('描画だけでは通信しない'));
  const connection: Api = { get: unused, post: unused, text: unused };
  const html = renderToStaticMarkup(
    createElement(NewTask, {
      api: connection,
      catalog,
      initialRefs: [],
      initialProject: 'stock',
      onCreated: () => {},
      notify: () => {},
      refresh: unused,
    }),
  );
  const visible = html.replace(/<details.*?<\/details>/g, '');
  const places = ['name="project"', 'name="environment"', 'name="backend"', 'type="submit"'];
  const positions = places.map((place) => visible.indexOf(place));
  assert.ok(positions.every((position, index) => position > (positions[index - 1] ?? 0)));
  assert.equal(html.split('name="environment"').length, 2);
});
