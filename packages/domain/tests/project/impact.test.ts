import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Backend, Denial, Material } from '@sacty/contracts/config';
import type { ProjectDefinition, ProjectFault, TargetDefinition } from '@sacty/contracts/project';
import type { LayerItem } from '@sacty/contracts/task';

import { type ChangeJudgment, type DefinitionOutlook, judgeChange } from '../../src/project/impact.js';
import { accepted } from './support.js';

const registered = 'https://github.com/example/stock-context.git';
const shop = 'https://github.com/example/shop.git';
const depot = 'https://github.com/example/depot.git';
const unit = ['npm', 'test'];
const lint = ['npm', 'run', 'lint'];

const { config } = accepted();
config.environments = {
  strict: { image: 'node:strict', checks: [lint] },
  loose: { image: 'node:loose', selectable_checks: [unit, lint] },
};
const key = (url: string): string => url.toLowerCase().replace(/\.git$/, '');
const settings = { config, sameRepository: (a: string, b: string) => key(a) === key(b) };

type Guidance = NonNullable<DefinitionOutlook['guidance']['snapshot']>;

/** Every stage has the same material, as in the format sacty-v1. */
function guidance(parts: Partial<Material> = {}, rest: Partial<Guidance> = {}): { snapshot: Guidance } {
  const rules = [{ source: 'team/rules.md', text: '在庫数は推測しない' }];
  const material: Material = { rules, skills: {}, ...parts };
  return { snapshot: { stages: { respond: material, plan: material, implement: material }, ...rest } };
}

interface Parts extends Partial<Omit<DefinitionOutlook, 'definition'>> {
  definition?: Partial<ProjectDefinition>;
  targets?: Record<string, TargetDefinition>;
}

/** Without other information, every target can be used in the strict environment. */
function outlook(parts: Parts): DefinitionOutlook {
  const { definition, targets = { web: { repository: shop } }, ...rest } = parts;
  const { faults = {}, read_only = {} } = rest;
  const usable = Object.keys(targets).filter((name) => !(name in faults) && !(name in read_only));
  return {
    definition: {
      url: registered,
      definition: {
        name: '在庫管理',
        context: { format: 'sacty-v1', path: '.' },
        base_environment: 'sacty-base',
        targets,
        ...definition,
      },
    },
    faults,
    environments: Object.fromEntries(usable.map((name) => [name, ['strict']])),
    guidance: guidance(),
    ...rest,
  };
}

const judge = (before: Parts, after: Parts): ChangeJudgment =>
  judgeChange(outlook(before), outlook(after), settings);

const kinds = ({ impacts }: ChangeJudgment): string[] => impacts.map(({ kind }) => kind);

const fault = (message: string, code: ProjectFault['code'] = 'invalid'): ProjectFault => ({ code, message });

/** Guidance only counts if the definition points to another place. */
const elsewhere = { context: { format: 'sacty-v1', path: 'rules' } } satisfies Partial<ProjectDefinition>;

test('a change without an effect has nothing to read', () => {
  assert.deepEqual(judge({}, {}), { impacts: [] });
  // Neither the order nor a path that is covered already makes a difference.
  const before = { repository: shop, allowed_paths: ['src', 'docs'] };
  const after = { repository: 'https://github.com/Example/shop', allowed_paths: ['docs', 'src', 'src/api'] };
  assert.deepEqual(judge({ targets: { web: before } }, { targets: { web: after } }), { impacts: [] });
});

test('a limit that no longer applies is told, but it is up to people', () => {
  const cases: [Partial<TargetDefinition>, Partial<TargetDefinition>, string[], RegExp][] = [
    [{ allowed_paths: ['src'] }, {}, ['loosened'], /リポジトリ全体です。今は src だけ/],
    [{ allowed_paths: ['src'] }, { allowed_paths: ['src', 'docs'] }, ['loosened'], /src、docs/],
    [{ allowed_paths: ['src'] }, { allowed_paths: ['srcs'] }, ['loosened'], /srcs/],
    [{ allowed_paths: ['src'] }, { allowed_paths: ['src/api'] }, ['lost'], /狭まります/],
    [{}, { allowed_paths: ['src'] }, ['lost'], /狭まります/],
    [{ checks: [unit, lint] }, { checks: [lint] }, ['loosened'], /検証が減ります（npm test）/],
    [{}, { branch: 'develop' }, ['changed'], /既定のブランチ から develop/],
  ];
  for (const [before, after, expected, message] of cases) {
    const judged = judge(
      { targets: { web: { repository: shop, ...before } } },
      { targets: { web: { repository: shop, ...after } } },
    );
    assert.deepEqual(kinds(judged), expected, String(message));
    assert.match(judged.impacts[0].message, message);
    assert.equal(judged.impacts[0].target, 'web');
    assert.equal(judged.refusal, undefined);
  }
});

test('what is fetched is told apart from what may be changed', () => {
  const src = { source_paths: ['src'], allowed_paths: ['src'] };
  const cases: [Partial<TargetDefinition>, Partial<TargetDefinition>, [string, RegExp][]][] = [
    // More leaves the repository, although exactly the same may be changed.
    [src, { allowed_paths: ['src'] }, [['loosened', /取得するのはリポジトリ全体です。今は src だけ/]]],
    [src, { ...src, source_paths: ['src', 'docs'] }, [['loosened', /取得しない所（docs）も取得する/]]],
    [{ allowed_paths: ['src'] }, src, [['lost', /取得する範囲が狭まります。取得するのは src です/]]],
    // Without its own list, the change follows what is fetched.
    [
      { source_paths: ['src'] },
      { source_paths: ['src', 'docs'] },
      [
        ['loosened', /取得しない所（docs）も/],
        ['loosened', /変更できない所（docs）も/],
      ],
    ],
    [
      {},
      { source_paths: ['src'] },
      [
        ['lost', /取得する範囲が狭まります/],
        ['lost', /変更できる範囲が狭まります/],
      ],
    ],
    [{ source_paths: ['src'] }, src, []],
    // The list is cut after three paths, but never what is new in it.
    [
      { source_paths: ['a', 'b', 'c'], allowed_paths: ['a'] },
      { source_paths: ['a', 'b', 'c', 'private'], allowed_paths: ['a'] },
      [['loosened', /（private）.*a、b、c ほか 1 件/]],
    ],
  ];
  for (const [before, after, expected] of cases) {
    const { impacts, refusal } = judge(
      { targets: { web: { repository: shop, ...before } } },
      { targets: { web: { repository: shop, ...after } } },
    );
    assert.deepEqual(
      impacts.map(({ kind }) => kind),
      expected.map(([kind]) => kind),
      JSON.stringify(after),
    );
    for (const [index, [, message]] of expected.entries()) assert.match(impacts[index].message, message);
    assert.equal(refusal, undefined);
  }
});

test('a check only counts as missing if nothing runs it any more', () => {
  const web = (parts: Partial<TargetDefinition>) => ({ web: { repository: shop, ...parts } });
  // The strict environment always runs it, so selecting it as well changes nothing.
  assert.deepEqual(judge({ targets: web({ checks: [lint] }) }, { targets: web({}) }), { impacts: [] });

  // Nothing about the checks was edited, but the other environment does not run it.
  const loose = { targets: web({ environments: ['loose'], checks: [unit] }), environments: { web: ['loose'] } };
  const strict = { targets: web({ environments: ['strict'], checks: [unit] }) };
  const moved = judge(strict, loose);
  assert.deepEqual(kinds(moved), ['loosened', 'gained']);
  assert.match(moved.impacts[0].message, /npm run lint/);
  assert.match(moved.impacts[1].message, /loose が加わります。strict は使えなくなります/);
  const either = { ...strict, environments: { web: ['strict', 'loose'] } };
  assert.deepEqual(kinds(judge(strict, either)), ['loosened', 'gained']);
  assert.deepEqual(kinds(judge(either, strict)), ['lost']);
});

test('without a list, all environments of the operator are open, also those of later', () => {
  const limited = { web: { repository: shop, environments: ['strict'] } };
  const { impacts, refusal } = judge({ targets: limited }, {});
  assert.deepEqual([impacts.length, impacts[0].kind, refusal], [1, 'gained', undefined]);
  assert.match(impacts[0].message, /検証の条件に合うものすべて（strict）/);
});

test('removing a target is a decision and not a mistake', () => {
  const both = { web: { repository: shop }, depot: { repository: depot } };
  const message = `対象 depot（${depot}）がなくなり、依頼で選べなくなります`;
  assert.deepEqual(judge({ targets: both }, {}), { impacts: [{ kind: 'lost', target: 'depot', message }] });
  const none = judge({}, { targets: {} });
  assert.deepEqual([kinds(none), none.refusal], [['lost', 'lost'], undefined]);
  assert.match(none.impacts[1].message, /相談と調査は対象なしで/);
  // Nobody loses what nobody could use.
  const broken = { targets: both, faults: { depot: fault('許可がありません', 'forbidden') } };
  assert.deepEqual(judge(broken, {}), { impacts: [] });
});

test('a target that points to another repository says where the work goes', () => {
  const both = { web: { repository: shop }, depot: { repository: depot } };
  const { impacts } = judge({}, { targets: { web: { repository: depot } } });
  assert.equal(impacts[0].kind, 'gained');
  assert.ok(impacts[0].message.includes(shop) && impacts[0].message.includes(depot));
  // The project could already change this one.
  const known = judge({ targets: both }, { targets: { ...both, web: { repository: depot, branch: 'next' } } });
  assert.deepEqual(kinds(known), ['changed', 'changed']);
});

test('a target that moves does not get around the limits of the other repository unnoticed', () => {
  const audit = ['npm', 'audit'];
  const limited = { repository: depot, source_paths: ['public'], checks: [unit] };
  const move = (
    from: Partial<TargetDefinition>,
    to: Partial<TargetDefinition>,
    others: Record<string, TargetDefinition> = { depot: limited },
  ) => {
    const before = { web: { repository: shop, ...from }, depot: limited };
    const { impacts, refusal } = judge(
      { targets: before },
      { targets: { web: { repository: depot, ...to }, ...others } },
    );
    assert.equal(refusal, undefined);
    return impacts.filter(({ target }) => target === 'web');
  };

  const open = move({}, { checks: [unit] });
  assert.deepEqual([open.length, open[0].kind], [1, 'loosened']);
  assert.match(open[0].message, /取得するのはリポジトリ全体です。変更できるのはリポジトリ全体です/);
  assert.match(open[0].message, /変更後の Git を扱う今の対象では取得しない所も.*変更できない所も/);
  // The limit counts as it is now, even if the same change removes or moves the other target.
  assert.deepEqual(move({}, { checks: [unit] }, {}), open);
  assert.deepEqual(move({}, { checks: [unit] }, { depot: { ...limited, repository: shop } }), open);

  const [reading, ...rest] = move({}, { allowed_paths: ['public'], checks: [unit] });
  assert.deepEqual([reading.kind, rest], ['loosened', []]);
  assert.match(reading.message, /取得しない所も/);
  assert.doesNotMatch(reading.message, /変更できない所も/);

  // The paths of the two repositories are not compared with each other.
  const inside = move({ source_paths: ['src'] }, { source_paths: ['public/api'], checks: [unit] });
  assert.deepEqual([inside.length, inside[0].kind], [1, 'changed']);
  assert.match(inside[0].message, /取得するのは public\/api です/);
  assert.doesNotMatch(inside[0].message, /今の対象|絞っている/);

  // Every missing check is told once, whichever of the two targets ran it.
  const unchecked = move({ checks: [unit, audit] }, { source_paths: ['public/api'] });
  assert.deepEqual(
    unchecked.map(({ kind }) => kind),
    ['loosened', 'loosened'],
  );
  assert.match(unchecked[0].message, /今の対象で必ず行う検証（npm test）を、この対象では行いません/);
  assert.match(unchecked[1].message, /検証が減ります（npm audit）/);
});

test('a target that moves to an unknown repository without its limit is told', () => {
  const move = (to: Partial<TargetDefinition>) =>
    judge(
      { targets: { web: { repository: shop, allowed_paths: ['src'] } } },
      { targets: { web: { repository: depot, ...to } } },
    );
  const open = move({});
  assert.deepEqual(kinds(open), ['loosened']);
  assert.match(open.impacts[0].message, /絞っている範囲が、変更後の Git では全体になります/);
  const limited = move({ allowed_paths: ['docs'] });
  assert.deepEqual(kinds(limited), ['gained']);
  assert.match(limited.impacts[0].message, /変更できるのは docs です$/);
});

test('a target only for questions does not hide the limits of the others', () => {
  const read_only = { notes: fault('実行する検証がない', 'forbidden') };
  const targets = {
    web: { repository: shop },
    depot: { repository: depot, allowed_paths: ['public'], checks: [unit] },
    notes: { repository: depot, branch: 'next' },
  };
  // One of them moves, and the other one is new.
  for (const name of ['web', 'all']) {
    const after = { ...targets, [name]: { repository: depot } };
    const { impacts } = judge({ targets, read_only }, { targets: after, read_only });
    assert.deepEqual([impacts.length, impacts[0].kind, impacts[0].target], [1, 'loosened', name]);
    assert.match(impacts[0].message, /変更できない所も.*（npm test）を、この対象では行いません/);
    // Both of them fetch everything already.
    assert.doesNotMatch(impacts[0].message, /取得しない所も/);
  }
});

test('only what works now and would stop refuses the change', () => {
  const forbidden = fault('許可がありません', 'forbidden');
  const unsuitable = fault('使える作業環境がありません', 'forbidden');
  const cases: [string, Parts, 'operator' | 'editor'][] = [
    ['repository', { faults: { web: forbidden } }, 'operator'],
    ['environment', { read_only: { web: unsuitable } }, 'operator'],
    ['definition', { targets: {}, faults: { web: fault('branch が不正です') } }, 'editor'],
    ['rules', { definition: elsewhere, guidance: { fault: fault('規約のフォルダーがありません') } }, 'editor'],
    ['base', { definition: { base_environment: 'unknown' } }, 'operator'],
  ];
  for (const [name, broken, needs] of cases) {
    const { impacts, refusal } = judge({}, broken);
    assert.match(refusal ?? '', /提案できません/, name);
    const [first] = impacts;
    assert.deepEqual([first.kind, first.needs], ['lost', needs], name);

    // Somebody can still correct anything else while this one is there.
    const other = { ...broken, definition: { ...broken.definition, name: '在庫' } };
    const unrelated = judge(broken, other);
    assert.deepEqual([kinds(unrelated), unrelated.refusal], [['changed'], undefined], name);
    // And the correction itself is good news.
    const repaired = judge(broken, {});
    assert.equal(repaired.refusal, undefined, name);
    assert.ok(kinds(repaired).includes('gained'), name);
  }
});

test('an environment that the definition selects can be corrected by the editor', () => {
  const targets = { web: { repository: shop, environments: ['typo'] } };
  const { impacts, refusal } = judge({}, { targets, read_only: { web: fault('typo は未登録', 'forbidden') } });
  assert.match(refusal ?? '', /対象 web: typo は未登録/);
  assert.deepEqual(impacts, [
    {
      kind: 'lost',
      target: 'web',
      message: '対象 web は、相談と調査だけになり、コードを変える依頼には使えなくなります。typo は未登録',
      needs: 'editor',
    },
  ]);
});

test('an attempt that was not enough is told, but it is not refused', () => {
  const before = { faults: { web: fault('許可がありません', 'forbidden') } };
  const after = { read_only: { web: fault('使える作業環境がありません', 'forbidden') } };
  assert.deepEqual(kinds(judge(before, after)), ['gained']);
  const other = judge(before, { faults: { web: fault('作業先が複数あります', 'forbidden') } });
  assert.deepEqual([kinds(other), other.refusal], [['changed'], undefined]);
  assert.match(other.impacts[0].message, /変更後も使えません。作業先が複数/);
});

test('a new target may wait for the operator', () => {
  const targets = { web: { repository: shop }, depot: { repository: depot } };
  const { impacts, refusal } = judge(
    {},
    { targets, faults: { depot: fault('許可がありません', 'forbidden') } },
  );
  assert.equal(refusal, undefined);
  assert.deepEqual([impacts[0].kind, impacts[0].target, impacts[0].needs], ['gained', 'depot', 'operator']);
  assert.match(impacts[0].message, /リポジトリ全体です。まだ使えません。許可がありません/);
  // The only target was used without naming it until now.
  assert.match(impacts[1].message, /2 件になる/);
});

test('a new target without a check needs its editor as long as there is one to select', () => {
  const targets = { web: { repository: shop }, depot: { repository: depot } };
  const unchecked = { read_only: { depot: fault('実行する検証がない', 'forbidden') } };
  const add = (environments: typeof config.environments, parts: Parts) => {
    const after = outlook({ targets, ...parts });
    const judged = judgeChange(outlook({}), after, { ...settings, config: { ...config, environments } });
    assert.equal(judged.refusal, undefined);
    return judged.impacts.find(({ target }) => target === 'depot');
  };
  const offered = { loose: { image: 'node:loose', selectable_checks: [unit] } };
  assert.equal(add(offered, unchecked)?.needs, 'editor');
  assert.equal(add({ bare: { image: 'node:bare' } }, unchecked)?.needs, 'operator');

  // The permission comes from the operator, but the same pull request can already select a check.
  const denied = { faults: { depot: fault('許可がありません', 'forbidden') } };
  const both = add(offered, denied);
  assert.equal(both?.needs, 'operator');
  assert.match(both?.message ?? '', /許可がありません。このほかに.*その対象の checks に/);
  assert.doesNotMatch(both?.message ?? '', /npm/);
  // Where a check always runs, the target has nothing to select.
  const strict = { ...offered, strict: { image: 'node:strict', checks: [lint] } };
  assert.doesNotMatch(add(strict, denied)?.message ?? '', /checks/);
});

test('another target does not get around a limit unnoticed', () => {
  const web = { repository: shop, allowed_paths: ['src'], checks: [unit] };
  const add = (all: TargetDefinition, before: Parts = {}) => {
    const { impacts } = judge({ targets: { web }, ...before }, { targets: { web, all } });
    return impacts.find(({ target }) => target === 'all');
  };
  assert.equal(add({ ...web, allowed_paths: ['src/api'] })?.kind, 'gained');
  assert.equal(add({ repository: depot })?.kind, 'gained');
  assert.match(add({ ...web, allowed_paths: undefined })?.message ?? '', /今の対象では変更できない所も/);
  assert.match(add({ ...web, branch: 'next', checks: undefined })?.message ?? '', /npm test.*行いません/);
  // It can also fetch more without a wider change.
  const narrow = { ...web, source_paths: ['src'] };
  const reading = judge({ targets: { web: narrow } }, { targets: { web: narrow, all: web } });
  const more = reading.impacts.find(({ target }) => target === 'all');
  assert.equal(more?.kind, 'loosened');
  assert.match(more?.message ?? '', /今の対象では取得しない所も/);
  assert.doesNotMatch(more?.message ?? '', /今の対象では変更できない所も/);
  // The same goes for an entry that could not be read until now.
  const repaired = add({ repository: shop }, { faults: { all: fault('branch が不正です') } });
  assert.equal(repaired?.kind, 'loosened');
  assert.match(repaired?.message ?? '', /不備を直します/);
});

test('a new entry with an error is refused, but an old one can move', () => {
  const broken = (name: string, message = `${name} の branch が不正です`): Parts => ({
    definition: { faults: { [name]: fault(message) } },
    faults: { [name]: fault(message) },
  });
  const added = judge({}, broken('depot'));
  assert.match(added.refusal ?? '', /対象 depot: depot の branch/);
  assert.deepEqual([added.impacts[0].kind, added.impacts[0].needs], ['changed', 'editor']);
  // An invalid name is told by its position, which changes with every entry above it.
  assert.equal(judge(broken('（2件目）'), broken('（1件目）')).refusal, undefined);
  assert.equal(judge(broken('depot'), broken('store')).refusal, undefined);

  // Two targets for one place stop each other for one reason.
  const same = fault('web、copy は同じ範囲を指しています', 'ambiguous');
  const faults = { web: same, copy: same };
  const { refusal = '' } = judge({}, { targets: {}, definition: { faults }, faults });
  assert.equal(refusal.split(same.message).length, 2);
  assert.match(refusal, /対象 web、copy: /);
});

test('a definition that nobody can read is replaced without a comparison', () => {
  const before = { fault: fault('sacty.project.yaml: name が不正です') };
  const targets = { web: { repository: shop }, depot: { repository: depot, allowed_paths: ['src'] } };
  const faults = { depot: fault('許可がありません', 'forbidden') };
  const { impacts, refusal } = judgeChange(before, outlook({ targets, faults }), settings);
  assert.equal(refusal, undefined);
  assert.deepEqual(
    impacts.map(({ kind, needs }) => [kind, needs]),
    [
      ['gained', undefined],
      ['changed', undefined],
      ['changed', 'operator'],
    ],
  );
  // The limit on changes of the other one does not limit what is fetched.
  assert.match(
    impacts[1].message,
    /比べられません.*対象 web、depot は、リポジトリ全体を取得します。対象 web は、リポジトリ全体を変更できます/,
  );

  // One error after the other can be corrected.
  const still = outlook({ guidance: { fault: fault('規約のフォルダーがありません') } });
  const partly = judgeChange(before, still, settings);
  assert.equal(partly.refusal, undefined);
  assert.match(partly.impacts[0].message, /まだ受け付けられません。規約を読めません/);
});

test('a change that makes an old error count is refused only if something works now', () => {
  const broken = { fault: fault('repositories.yaml: 対象が不正です') };
  const { impacts, refusal } = judgeChange(outlook({ targets: {} }), broken, settings);
  assert.match(refusal ?? '', /提案できません.*新しい依頼を受け付けられなくなります。repositories\.yaml/);
  assert.deepEqual([impacts.length, impacts[0].kind, impacts[0].needs], [1, 'lost', 'editor']);

  // Nothing worked before either, so the files can be corrected one after the other.
  const stopped = outlook({ guidance: { fault: fault('規約のフォルダーがありません') } });
  for (const before of [stopped, { fault: fault('sacty.project.yaml: name が不正です') }]) {
    const partly = judgeChange(before, broken, settings);
    assert.equal(partly.refusal, undefined);
    assert.deepEqual([partly.impacts.length, partly.impacts[0].needs], [1, 'editor']);
    assert.match(partly.impacts[0].message, /まだ使えません。repositories\.yaml/);
  }
});

test('fewer prohibitions or protections are told, whatever they are called', () => {
  const push: Denial = { provider: 'codex', source: 'old/codex', command: ['git', 'push'] };
  const secret: Denial = { provider: 'claude', source: 'old/claude', rule: 'Read(./private/**)' };
  const compare = (before: Partial<Material>, after: Partial<Material>) =>
    judge({ guidance: guidance(before) }, { definition: elsewhere, guidance: guidance(after) });

  const lifted = compare({ denials: [push, secret] }, { denials: [push] });
  assert.deepEqual([kinds(lifted), lifted.refusal], [['loosened', 'changed'], undefined]);
  assert.match(lifted.impacts[0].message, /禁止 1 件.*old\/claude/);
  assert.doesNotMatch(lifted.impacts[0].message, /private/);

  // The same rule in another file and a wider rule still forbid it.
  const kept: Denial[] = [
    { ...push, source: 'new/codex', command: ['git'] },
    { ...secret, source: 'new/claude' },
  ];
  assert.deepEqual(kinds(compare({ denials: [push, secret] }, { denials: kept })), ['changed']);
  const narrower: Denial = { ...push, command: ['git', 'push', '--tags'] };
  assert.deepEqual(kinds(compare({ denials: [push] }, { denials: [narrower] })), ['loosened', 'changed']);
  // The rules of one CLI do not bind the other one.
  const other: Denial = { ...secret, rule: 'Bash(git push:*)' };
  assert.deepEqual(kinds(compare({ denials: [push] }, { denials: [other] })), ['loosened', 'changed']);

  const skill = { source: 'team/skills/count', text: '数える', locked: true };
  const open = compare({ skills: { count: skill } }, { skills: { count: { ...skill, locked: false } } });
  assert.deepEqual(kinds(open), ['loosened', 'changed']);
  assert.match(open.impacts[0].message, /保護がなくなります（スキル count）/);
});

test('guidance that is not found leaves only the built-in one', () => {
  const versions = [
    { name: 'sacty-default', origin: 'builtin' as const, ref: '', commit: '', digest: '' },
    { name: registered, origin: 'git' as const, url: registered, ref: '', commit: '', digest: '' },
  ];
  const composed = (...sources: string[]) => {
    const items = sources.map((source): LayerItem => ({ kind: 'rule', source, use: 'adopted' }));
    const rules = sources.map((source) => ({ source, text: source }));
    return guidance({ rules }, { versions, record: { format: 'sacty-v1', reader: 1, items, warnings: [] } });
  };
  const builtin = 'sacty-default/rules.md';
  const before = { guidance: composed(builtin, `${registered}/rules.md`) };
  const { impacts, refusal } = judge(before, { definition: elsewhere, guidance: composed(builtin) });
  assert.equal(refusal, undefined);
  assert.equal(impacts[0].kind, 'loosened');
  assert.match(impacts[0].message, /同梱の規約だけ/);
  assert.match(impacts[1].message, /今の規約 1 件は使わなくなります/);
});

test('another place for the guidance says who decides about it', () => {
  const move = (repo: string, after = guidance()) =>
    judge({}, { definition: { context: { format: 'kouba', repo, path: '.' } }, guidance: after }).impacts;
  const [moved, ...others] = move(depot);
  assert.deepEqual([moved.kind, others], ['changed', []]);
  assert.ok(moved.message.includes(`${depot} を編集できる人が規約を決めます`));
  assert.match(moved.message, /内容は今と同じ/);
  // Another spelling of the registered repository has the same editors.
  assert.doesNotMatch(move('https://github.com/Example/stock-context')[0].message, /編集できる人/);

  // The operator has replaced the guidance, so the definition has no effect on it now.
  const versions = [{ name: '手元の規約', origin: 'local' as const, ref: '', commit: '', digest: '' }];
  assert.match(move(depot, guidance({}, { versions }))[0].message, /手元の規約を使うため、規約は変わりません/);
});

test('guidance that no worker could follow stops the intake', () => {
  const change = (parts: Partial<Material>, before: Partial<Material> = {}) =>
    judge({ guidance: guidance(before) }, { definition: elsewhere, guidance: guidance(parts) });
  const edit: Denial = { provider: 'claude', source: 'team/claude', rule: 'Edit(**)' };
  assert.match(change({ denials: [edit] }).refusal ?? '', /実装を受け付けられなくなります/);
  assert.match(change({ pack: 'digest' }).refusal ?? '', /新しい依頼を.*workspace: task/);
  // One backend that can hold the files is enough.
  const shared: Backend = { kind: 'docker', image: 'worker:dev', workspace: 'task' };
  const able = { ...settings, config: { ...config, backends: { ...config.backends, shared } } };
  const packed = outlook({ definition: elsewhere, guidance: guidance({ pack: 'digest' }) });
  assert.equal(judgeChange(outlook({}), packed, able).refusal, undefined);
  // The CLI in use is Claude Code, and what stops the other one stops nothing here.
  const bash: Denial = { provider: 'codex', source: 'team/codex', command: ['bash'] };
  assert.equal(change({ denials: [bash] }).refusal, undefined);
  assert.equal(change({ denials: [edit] }, { denials: [edit] }).refusal, undefined);
});

test('a connection that fails once is not the fault of the change', () => {
  const failed = { guidance: { fault: fault('Git に接続できません', 'unreachable') } };
  assert.deepEqual(judge({}, failed), { impacts: [] });
  // With another place, nobody could tell what the change does.
  const { impacts, refusal } = judge({}, { definition: elsewhere, ...failed });
  assert.match(refusal ?? '', /接続できません/);
  assert.equal(impacts[0].needs, undefined);
});

test('a message does not repeat what looks like a credential', () => {
  const command = ['fetch', 'https://user:synthetic@example.invalid'];
  const before = {
    definition: { name: 'token: synthetic' },
    targets: { web: { repository: shop, checks: [command] } },
  };
  const judged = judge(before, {});
  assert.deepEqual(kinds(judged), ['loosened', 'changed']);
  assert.ok(!JSON.stringify(judged).includes('synthetic'));
});

test('the base environment and the notices of the reading are part of the change', () => {
  const { impacts } = judge({}, { definition: { base_environment: 'strict' }, warnings: ['対象は使いません'] });
  assert.deepEqual(
    impacts.map(({ message }) => message),
    ['対象は使いません', 'コードを変えない依頼の作業環境が sacty-base から strict に変わります'],
  );
  assert.deepEqual(judge({ warnings: ['対象は使いません'] }, { warnings: ['対象は使いません'] }), {
    impacts: [],
  });
});
