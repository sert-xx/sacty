import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GuidanceRecord } from '@/features/guidance';
import { guidanceOrigin, itemLabel, layerPlace, skillText } from '@/features/guidance/model';
import { setLanguage } from '@/lib/locale';
import type { ContextMaterial, StageMaterial } from '@/lib/types';

const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。（）「」]/u;

afterEach(() => setLanguage('ja'));

// サーバーと規約から届く文。どちらの言語でも書き換えない。
const reason = '同じ禁止を再現できません';
const warning = '読めないファイルを除きました';
const layer = '共通の規約';

const stage: StageMaterial = {
  rules: [],
  skills: {},
  denials: [
    { provider: 'claude', source: 'team/settings.json', rule: 'Read(./secret-area/**)' },
    { provider: 'codex', source: 'team/rules', unenforceable: reason },
  ],
  unavailable: [
    { kind: 'mcp', name: 'tracker', source: 'team/1.yaml' },
    { kind: 'platform', name: 'cluster', source: 'team/2.yaml' },
    { kind: 'image', source: 'team/3.yaml' },
    { kind: 'mcp', name: 'search', source: 'team/4.yaml' },
  ],
};
const entry = { digest: 'e'.repeat(64), lines: 1, bytes: 1 };
const material: ContextMaterial = {
  digest: 'd',
  stages: { plan: stage },
  versions: [
    { name: 'builtin', origin: 'builtin', ref: '', commit: '', digest: 'd1' },
    { name: layer, origin: 'local', ref: '', commit: '', digest: 'd2' },
  ],
  record: {
    format: 'sacty-v1',
    reader: 1,
    items: [
      { kind: 'rule', source: 'team/AGENTS.md', use: 'adopted' },
      { kind: 'skill', name: 'review', source: 'team/review', use: 'adopted', locked: true, by: 'team' },
      { kind: 'skill', name: 'audit', source: 'team/audit', use: 'adopted' },
      { kind: 'skill', name: 'review', source: 'app/review', use: 'refused', by: 'team' },
      { kind: 'skill', name: 'draft', source: 'app/draft', use: 'removed', by: 'team' },
      { kind: 'skill', name: 'plan', source: 'app/plan', use: 'replaced', by: 'team' },
      { kind: 'rule', source: 'app/AGENTS.md', use: 'shadowed' },
      { kind: 'skill', name: 'approval', source: 'team/yaml', use: 'refused', locked: true, by: 'team' },
    ],
    warnings: [{ source: 'team/review', message: warning }],
    files: { 'skills/audit/SKILL.md': entry, 'skills/audit/scripts/run.mjs': entry },
    scripts: ['skills/audit/scripts/run.mjs'],
  },
};

const render = () => renderToStaticMarkup(createElement(GuidanceRecord, { material }));

test('英語の採用結果に訳し残しがなく、規約の名前とサーバーの理由は変えない', () => {
  const before = render();
  setLanguage('en');
  const html = render();
  let rest = html;
  for (const value of [reason, warning, layer]) {
    assert.ok(before.includes(value) && html.includes(value), value);
    rest = rest.replaceAll(value, '');
  }
  assert.doesNotMatch(rest, japanese);
  assert.doesNotMatch(html, /secret-area/);
  setLanguage('ja');
  assert.equal(render(), before);
});

test('英語でも、件数、使わない理由、残りの数を文として読める', () => {
  setLanguage('en');
  const html = render();
  for (const part of [
    'Uses 1 rule and 2 skills. 4 more not used.',
    'The skills contain 2 files, including 1 script that can be run.',
    `Stages that use Codex will not start. ${reason}`,
    'tracker (external tool connection)',
    ', and 1 more',
    'Rules and skills in use: 3 (1 protected)',
    'Skill review · Protected',
    'Removed by a later layer',
    'Sources and versions: 2 layers',
    'Claude Code · 1 rule<',
  ])
    assert.ok(html.includes(part), part);
});

test('規約の場所とスキルの説明も切り替え、渡された本文と取得元は変えない', () => {
  setLanguage('en');
  const place = { origin: 'local', ref: '' } as const;
  for (const shown of [guidanceOrigin(undefined), guidanceOrigin(material), layerPlace(place)])
    assert.doesNotMatch(shown, japanese);
  assert.equal(layerPlace({ github: 'example/rules', ref: 'main' }), 'example/rules · main · /');
  assert.equal(itemLabel({ kind: 'skill', name: '点検', source: 'a', use: 'adopted' }), 'Skill 点検');
  const skill = { source: 'team/review', locked: false };
  assert.equal(skillText({ ...skill, text: '本文' }), '本文');
  assert.match(
    skillText({ ...skill, text: '', packed: true, description: '差分を読む' }),
    /^差分を読む\nPassed to the environment/,
  );
});
