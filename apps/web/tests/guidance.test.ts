import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GuidanceRecord } from '@/features/guidance';
import {
  describeGuidance,
  groupStages,
  guidanceOrigin,
  layerPlace,
  skillText,
} from '@/features/guidance/model';
import type { ContextMaterial, Stage, StageMaterial } from '@/lib/types';

const stage: StageMaterial = {
  rules: [],
  skills: {},
  denials: [
    { provider: 'claude', source: 'team/settings.json', rule: 'Read(./secret-area/**)' },
    { provider: 'codex', source: 'team/rules', unenforceable: '同じ禁止を再現できません' },
  ],
  unavailable: [{ kind: 'mcp', name: 'tracker', source: 'team/.mcp.json' }],
};
const material: ContextMaterial = {
  digest: 'd',
  // どの工程にも同じ内容が入る。
  stages: { plan: stage, implement: stage },
  versions: [
    { name: 'builtin', origin: 'builtin', ref: '', commit: '', digest: 'd1' },
    {
      name: 'team',
      origin: 'git',
      url: 'https://git.example.com/team/rules',
      ref: 'main',
      directory: 'guide',
      commit: 'b'.repeat(40),
      digest: 'd2',
    },
  ],
  record: {
    format: 'sacty-v1',
    reader: 1,
    items: [
      { kind: 'rule', source: 'team/AGENTS.md', use: 'adopted' },
      { kind: 'skill', name: 'review', source: 'team/skills/review', use: 'adopted', locked: true },
      { kind: 'skill', name: 'review', source: 'app/skills/review', use: 'refused', by: 'team' },
    ],
    warnings: [{ source: 'team/skills/review', message: '読めないファイルを除きました' }],
  },
};

test('採用と除外の理由をまとめ、工程ごとの同じ内容を重ねて数えない', () => {
  const guidance = describeGuidance(material);
  assert.ok(guidance);
  assert.deepEqual([guidance.rules, guidance.skills, guidance.excluded.length], [1, 1, 1]);
  assert.match(guidance.excluded[0].reason, /保護/);
  assert.equal(guidance.unavailable.length, 1);
  assert.deepEqual(
    guidance.blocked.map(({ provider }) => provider),
    ['Codex'],
  );
  assert.deepEqual(guidance.denials, [{ provider: 'Claude Code', source: 'team/settings.json', count: 1 }]);
});

test('保護した層と取り除いた層を示し、名前だけの保護を使わない定義に数えない', () => {
  const guarded: ContextMaterial = {
    ...material,
    record: {
      format: 'sacty-v1',
      reader: 1,
      items: [
        { kind: 'skill', name: 'review', source: 'base/review', use: 'adopted', locked: true, by: 'team' },
        { kind: 'skill', name: 'draft', source: 'base/draft', use: 'removed', by: 'team' },
        { kind: 'skill', name: 'approval', source: 'team/yaml', use: 'refused', locked: true, by: 'team' },
      ],
      warnings: [],
    },
  };
  const guidance = describeGuidance(guarded);
  assert.deepEqual(
    guidance?.excluded.map(({ item }) => item.name),
    ['draft'],
  );
  assert.deepEqual(
    guidance?.reserved.map(({ name }) => name),
    ['approval'],
  );
  const html = renderToStaticMarkup(createElement(GuidanceRecord, { material: guarded }));
  for (const part of ['ほかの 1 件は使いません', '保護した名前 1 件', '使う規約とスキル 1 件（うち保護 1 件）'])
    assert.ok(html.includes(part), part);
  assert.match(html, /スキル review · 保護<.*?base\/review<.*?保護した層 · team</);
  assert.match(html, /後の層が取り除いています<.*?base\/draft → team</);
  // 保護した層の記録がない依頼では、層を補わない。
  const earlier = renderToStaticMarkup(createElement(GuidanceRecord, { material }));
  assert.match(earlier, /スキル review · 保護</);
  assert.doesNotMatch(earlier, /保護した層|保護した名前/);
});

test('記録のない形式では、除外がないとは示さない', () => {
  const plain = { ...material, record: undefined };
  assert.equal(describeGuidance(plain), null);
  assert.equal(renderToStaticMarkup(createElement(GuidanceRecord, { material: plain })), '');
});

test('依頼に影響することだけを開いて示し、禁止の中身と取得元の全桁は出さない', () => {
  const html = renderToStaticMarkup(createElement(GuidanceRecord, { material }));
  const [shown] = html.split('<details');
  for (const part of ['規約 1 件とスキル 1 件', 'tracker', 'Codex を使う工程は始めません'])
    assert.ok(shown.includes(part), part);
  assert.doesNotMatch(shown, /読めないファイル|保護している/);
  for (const part of ['読めないファイルを除きました', 'app/skills/review → team', 'Sacty の標準'])
    assert.ok(html.includes(part), part);
  assert.doesNotMatch(html, /secret-area|<details[^>]* open=""|style=/);
  assert.ok(!html.includes('b'.repeat(40)));
});

test('使えない連携が多くても、名前を 3 件まで開いて示し、残りと取得元は畳む', () => {
  const unavailable = [1, 2, 3, 4, 5].map((n) => ({
    kind: 'mcp' as const,
    name: `tool-${n}`,
    source: `team/${n}.yaml`,
  }));
  const many = { ...material, stages: { plan: { ...stage, unavailable } } };
  const [shown, ...folded] = renderToStaticMarkup(createElement(GuidanceRecord, { material: many })).split(
    '<details',
  );
  assert.match(shown, /使えない連携 5 件.*tool-1.*tool-3.* ほか 2 件/);
  assert.doesNotMatch(shown, /tool-4|team\/1\.yaml/);
  assert.match(folded.join(''), /tool-5.*team\/5\.yaml/);
});

test('本文が同じ工程は 1 つにまとめ、違う工程は分けたまま、渡した順に示す', () => {
  const rules = [{ source: 'team/AGENTS.md', text: '本文' }];
  const names: [Stage, string][] = [
    ['plan', '要件・設計'],
    ['implement', '実装'],
    ['review', '観測'],
    ['decide', '総合判断'],
  ];
  const common = { ...stage, rules };
  // 禁止と連携は採用の記録で示すので、本文が同じなら分けない。
  const stages = { plan: common, implement: { ...stage, rules: [] }, review: { ...common, denials: [] } };
  const groups = groupStages({ ...material, stages }, names);
  assert.deepEqual(
    groups.map(({ labels }) => labels),
    [['要件・設計', '観測'], ['実装']],
  );
  assert.deepEqual(groups[0].content.rules, rules);
});

test('起動の対象があるときだけ、禁止では止まらないことを開いて示す', () => {
  const { record } = material;
  assert.ok(record);
  const entry = { digest: 'e'.repeat(64), lines: 1, bytes: 1 };
  const files = { 'skills/stock/SKILL.md': entry, 'skills/stock/scripts/audit.mjs': entry };
  const shown = (scripts: string[]): string => {
    const guided = { ...material, record: { ...record, files, scripts } };
    return renderToStaticMarkup(createElement(GuidanceRecord, { material: guided })).split('<details')[0];
  };
  const some = shown(['skills/stock/scripts/audit.mjs']);
  for (const part of ['うち 1 件のスクリプトが起動の対象', '禁止の設定では止まらない', '信頼できる規約'])
    assert.ok(some.includes(part), part);
  const none = shown([]);
  assert.ok(none.includes('うち 0 件のスクリプトが起動の対象'));
  assert.doesNotMatch(none, /止まらない/);
});

test('運用者が手元の規約を指定したときは、規約が Git で決まるとは示さない', () => {
  assert.match(guidanceOrigin(material), /^規約は、登録した Git/);
  const local = { name: '手元の規約', origin: 'local', ref: '', commit: '', digest: 'd3' } as const;
  const replaced = guidanceOrigin({ versions: [...material.versions, local] });
  assert.match(replaced, /^規約は、運用者が指定した制御側のフォルダー/);
  // 読めなかった規約の場所は分からない。
  assert.doesNotMatch(guidanceOrigin(undefined), /規約/);
});

test('層の場所と、本文を持たないスキルを、空欄や手元のパスで示さない', () => {
  assert.equal(layerPlace(material.versions[0]), 'Sacty に同梱');
  assert.equal(layerPlace(material.versions[1]), 'https://git.example.com/team/rules · main · guide');
  assert.match(layerPlace({ origin: 'local', ref: '' }), /^運用者が許可したフォルダー/);
  assert.equal(layerPlace({ github: 'example/rules', ref: 'main' }), 'example/rules · main · /');
  const skill = { source: 'team/skills/review', locked: false };
  assert.equal(skillText({ ...skill, text: '本文' }), '本文');
  assert.match(
    skillText({ ...skill, text: '', packed: true, description: '差分を読む' }),
    /^差分を読む\n.+Git/,
  );
});
