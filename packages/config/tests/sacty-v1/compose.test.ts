import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest } from '@sacty/contracts/digest';

import { defaultContext } from '../../src/default-context.js';
import { composeSactyV1, defaultVersion, LayerError } from '../../src/sacty-v1.js';
import type { Composition, Layer } from '../../src/sacty-v1.js';
import { layer, material, skill, warned } from './support.js';
import type { Texts } from './support.js';

const company = layer('company', {
  'rules.md': '# 会社の規約\n- 個人情報をログに出さない\n',
  'skills/review/SKILL.md': skill('会社のレビュー観点', '会社版'),
  'skills/release/SKILL.md': skill('リリース手順', '会社版'),
  'sacty-context.yaml': 'locked:\n  skills: [review]\n',
});
const team = layer('team', {
  'README.md': '利用者への説明',
  'rules/02-test.md': '- 試験を書く',
  'rules/01-style.md': '# チームの規約',
  'skills/review/SKILL.md': skill('チームのレビュー観点', 'チーム版'),
  'skills/release/SKILL.md': skill('チームのリリース手順', 'チーム版'),
  'skills/local/SKILL.md': skill('チームだけのスキル'),
  'sacty-context.yaml': 'extends: https://git.example.org/company.git#main\nremove:\n  skills: [review]\n',
});

function sources(composition: Composition): Record<string, string> {
  return Object.fromEntries(
    Object.entries(material(composition).skills).map(([name, { source }]) => [name, source]),
  );
}

function use(composition: Composition, source: string): (string | undefined)[] {
  const item = composition.record.items.find((found) => found.source === source);
  return [item?.use, item?.by];
}

test('rules add up from the default to the project, and later skills win unless protected', () => {
  const composition = composeSactyV1([company, team]);
  assert.deepEqual(
    material(composition).rules.map(({ source }) => source),
    ['sacty-default/rules.md', 'company/rules.md', 'team/rules/01-style.md', 'team/rules/02-test.md'],
  );
  assert.equal(material(composition).rules[1].text, '# 会社の規約\n- 個人情報をログに出さない');
  assert.deepEqual(sources(composition), {
    writing: 'sacty-default/skills/writing/SKILL.md',
    review: 'company/skills/review/SKILL.md',
    release: 'team/skills/release/SKILL.md',
    local: 'team/skills/local/SKILL.md',
  });
  assert.deepEqual(material(composition).skills.review, {
    source: 'company/skills/review/SKILL.md',
    text: skill('会社のレビュー観点', '会社版'),
    locked: true,
    description: '会社のレビュー観点',
  });
  // The removal and the replacement both met the protection.
  assert.deepEqual(
    warned(composition, /company が保護/).map(({ source }) => source),
    ['team/sacty-context.yaml', 'team/skills/review/SKILL.md'],
  );
  assert.deepEqual(use(composition, 'team/skills/review/SKILL.md'), ['refused', 'company']);
  assert.deepEqual(use(composition, 'company/skills/release/SKILL.md'), [
    'replaced',
    'team/skills/release/SKILL.md',
  ]);
  assert.equal(
    composition.record.items.some(({ source }) => source.includes('README')),
    false,
  );
});

test('every stage receives the same guidance, and equal layers give an equal result', () => {
  const composition = composeSactyV1([company, team]);
  assert.deepEqual(Object.keys(composition.stages).sort(), [
    'decide',
    'implement',
    'plan',
    'respond',
    'review',
  ]);
  for (const stage of Object.values(composition.stages)) assert.deepEqual(stage, material(composition));
  assert.equal(digest(composition), digest(composeSactyV1([company, team])));
  // Optional fields stay absent, so that they do not change the digest of the stages.
  assert.deepEqual(Object.keys(material(composition)).sort(), ['rules', 'skills']);
  assert.equal(composition.pack, undefined);
  assert.equal(composition.record.files, undefined);
});

test('the default layer applies alone and can be replaced, removed or protected', () => {
  const alone = composeSactyV1([]);
  assert.equal(material(alone).skills.writing.text, defaultContext['skills/writing/SKILL.md']);
  assert.deepEqual(alone.record.warnings, []);
  assert.equal(defaultVersion.name, 'sacty-default');
  assert.equal(defaultVersion.digest, digest(defaultContext));

  const own = layer('team', { 'skills/writing/SKILL.md': skill('チームの書き方') });
  assert.equal(sources(composeSactyV1([own])).writing, 'team/skills/writing/SKILL.md');

  const without = layer('team', { 'sacty-context.yaml': 'remove: {skills: [writing, unknown]}' });
  const removed = composeSactyV1([without]);
  assert.deepEqual(material(removed).skills, {});
  assert.deepEqual(use(removed, 'sacty-default/skills/writing/SKILL.md'), ['removed', 'team']);
  assert.deepEqual(removed.record.warnings, []);

  const parent = layer('company', { 'sacty-context.yaml': 'locked: {skills: [writing]}' });
  const kept = composeSactyV1([parent, own]);
  assert.equal(sources(kept).writing, 'sacty-default/skills/writing/SKILL.md');
  assert.equal(warned(kept, /company が保護.*上位のスキルを使います/).length, 1);
});

test('a name can be protected before anything defines it', () => {
  const parent = layer('company', { 'sacty-context.yaml': 'locked: {skills: [deploy]}' });
  const child = layer('team', { 'skills/deploy/SKILL.md': skill('配備') });
  const composition = composeSactyV1([parent, child]);
  assert.equal('deploy' in material(composition).skills, false);
  assert.deepEqual(use(composition, 'team/skills/deploy/SKILL.md'), ['refused', 'company']);
  assert.equal(warned(composition, /どちらも渡りません/).length, 1);

  // A layer protects what it defines itself.
  const both = layer('company', {
    'sacty-context.yaml': 'remove: {skills: [deploy]}\nlocked: {skills: [deploy]}',
    'skills/deploy/SKILL.md': skill('会社の配備'),
  });
  assert.equal(sources(composeSactyV1([both, child])).deploy, 'company/skills/deploy/SKILL.md');
});

/** The items that only tell who protects a name. */
function protections({ record }: Composition): (string | undefined)[][] {
  return record.items
    .filter(({ source }) => source.endsWith('/sacty-context.yaml'))
    .map(({ name, by }) => [name, by]);
}

test('a protection shows its layer even if nothing collides with it, and changes nothing else', () => {
  const inner = 'https://git.example.org/all.git//vendor/company';
  const audit = `${inner}/skills/org/audit/SKILL.md`;
  const files = { 'skills/org/audit/SKILL.md': skill('棚卸し') };
  const names = 'locked: {skills: [audit, deploy, deploy, writing]}';
  const owner = layer(inner, { ...files, 'sacty-context.yaml': names });
  // The first layer that protects a name stays the one to ask.
  const child = layer('team', { 'sacty-context.yaml': 'locked: {skills: [deploy, audit]}' });
  const composition = composeSactyV1([owner, child]);
  assert.deepEqual(use(composition, audit), ['adopted', inner]);
  assert.deepEqual(use(composition, 'sacty-default/skills/writing/SKILL.md'), ['adopted', inner]);
  const place = `${inner}/sacty-context.yaml`;
  assert.deepEqual(
    composition.record.items.filter(({ name }) => name === 'deploy'),
    [{ kind: 'skill', name: 'deploy', source: place, use: 'refused', by: inner, locked: true }],
  );
  assert.deepEqual(protections(composition), [['deploy', inner]]);
  assert.deepEqual(composition.record.warnings, []);

  const { rules, skills } = material(composition);
  const open = material(composeSactyV1([layer(inner, files)]));
  assert.deepEqual(rules, open.rules);
  assert.deepEqual(
    skills,
    Object.fromEntries(Object.entries(open.skills).map(([name, found]) => [name, { ...found, locked: true }])),
  );
});

test('a protection has an item of its own only while no skill shows its layer', () => {
  const manifest = 'sacty-context.yaml';
  const guide = 'skills/deploy/SKILL.md';
  const parent = layer('company', { [manifest]: 'locked: {skills: [deploy]}' });
  const child = layer('team', { [guide]: skill('配備') });
  const refused = composeSactyV1([parent, child]);
  assert.deepEqual(use(refused, `team/${guide}`), ['refused', 'company']);
  assert.deepEqual(protections(refused), []);

  // An attempt to remove the name leaves a warning, but no item.
  const removal = composeSactyV1([parent, layer('team', { [manifest]: 'remove: {skills: [deploy]}' })]);
  assert.deepEqual(protections(removal), [['deploy', 'company']]);
  assert.equal(warned(removal, /company が保護.*取り除けません/).length, 1);

  // The skill that is left in the record only shows who removed it.
  const both = layer('company', { [manifest]: 'remove: {skills: [deploy]}\nlocked: {skills: [deploy]}' });
  const removed = composeSactyV1([layer('base', { [guide]: skill('共通の配備') }), both]);
  assert.deepEqual(use(removed, `base/${guide}`), ['removed', 'company']);
  assert.deepEqual(protections(removed), [['deploy', 'company']]);
  assert.deepEqual(Object.keys(material(removed).skills), ['writing']);

  // A blank skill switches the name off, and has no item.
  const blank = layer('company', { [guide]: '', [manifest]: 'locked: {skills: [deploy]}' });
  assert.deepEqual(protections(composeSactyV1([blank])), [['deploy', 'company']]);
  assert.deepEqual(protections(composeSactyV1([blank, child])), []);

  const unprintable = layer('company', { [manifest]: 'locked: {skills: ["a\\nb"]}' });
  assert.deepEqual(protections(composeSactyV1([unprintable])), [['（表示できない名前）', 'company']]);
});

test('a single rule file takes precedence over the folder, even without content', () => {
  const files = { 'rules/b.md': '2', 'rules/a.md': '1', 'rules/README.md': '3', 'rules/sub/c.md': '4' };
  const several = composeSactyV1([layer('team', files)]);
  assert.deepEqual(
    material(several)
      .rules.slice(1)
      .map(({ text }) => text),
    ['3', '1', '2'],
  );
  assert.match(warned(several, /直下の \.md だけ/)[0].message, /rules\/sub\/c\.md/);

  for (const text of ['一つだけ', ' \n']) {
    const single = composeSactyV1([layer('team', { ...files, 'rules.md': text })]);
    assert.deepEqual(
      material(single)
        .rules.slice(1)
        .map((rule) => rule.text),
      text.trim() === '' ? [] : ['一つだけ'],
    );
    assert.deepEqual(use(single, 'team/rules/a.md'), ['shadowed', 'team/rules.md']);
    assert.equal(warned(single, /内容がない/).length, text.trim() === '' ? 1 : 0);
  }
});

test('rules with the same name in two layers both apply', () => {
  const composition = composeSactyV1([
    layer('company', { 'rules/style.md': '親' }),
    layer('team', { 'rules/style.md': '子' }),
  ]);
  assert.deepEqual(
    material(composition)
      .rules.slice(1)
      .map(({ text }) => text),
    ['親', '子'],
  );
});

test('groups are searched in the order of their folders, and the first of two equal names wins', () => {
  const composition = composeSactyV1([
    layer('team', {
      'skills/README.md': '説明',
      'skills/a-b/x/SKILL.md': skill('後'),
      'skills/a/x/SKILL.md': skill('先'),
      'skills/plain/SKILL.md': skill('平'),
    }),
  ]);
  assert.deepEqual(sources(composition), {
    writing: 'sacty-default/skills/writing/SKILL.md',
    plain: 'team/skills/plain/SKILL.md',
    x: 'team/skills/a/x/SKILL.md',
  });
  assert.deepEqual(use(composition, 'team/skills/a-b/x/SKILL.md'), ['shadowed', 'team/skills/a/x/SKILL.md']);
  assert.deepEqual(
    composition.record.warnings.map(({ source }) => source),
    ['team/skills/a-b/x/SKILL.md'],
  );
});

test('skills that the format does not search are named', () => {
  const composition = composeSactyV1([
    layer('team', {
      'skills/SKILL.md': skill('直下'),
      'skills/在庫/count/SKILL.md': skill('数える'),
      'skills/在庫/order/SKILL.md': skill('発注する'),
      'skills/画像/logo.md': 'スキルではない',
    }),
  ]);
  assert.deepEqual(Object.keys(material(composition).skills), ['writing']);
  assert.deepEqual(composition.record.warnings.map(({ source }) => source).sort(), [
    'team/skills/SKILL.md',
    'team/skills/在庫',
  ]);
});

/** The sources of all warnings about the layer "team", which also has rules. */
function noticed(texts: Texts): string[] {
  const { record } = composeSactyV1([layer('team', { 'rules.md': '規約', ...texts })]);
  return record.warnings.map(({ source }) => source).sort();
}

test('a skill whose file is written in another case is named once and changes nothing else', () => {
  const lower = { 'rules.md': '規約', 'skills/count/skill.md': skill('数える') };
  const composition = composeSactyV1([layer('team', lower)]);
  assert.deepEqual(composition.stages, composeSactyV1([layer('team', { 'rules.md': '規約' })]).stages);
  const [{ message, source }, ...others] = composition.record.warnings;
  assert.deepEqual([source, others], ['team/skills/count', []]);
  assert.match(message, /大文字と小文字が SKILL\.md と違う/);

  const cases: [Texts, string[]][] = [
    [{ 'skills/a/Skill.md': '', 'skills/b/SKILL.MD': '' }, ['team/skills/a', 'team/skills/b']],
    // Its other files and an example below it belong to the same skill.
    [
      { 'skills/a/skill.md': '', 'skills/a/data/x.csv': '', 'skills/a/examples/skill.md': '' },
      ['team/skills/a'],
    ],
    // Only the outer folder is lost. The inner skill is still found.
    [{ 'skills/a/skill.md': '', 'skills/a/b/SKILL.md': skill('内側') }, ['team/skills/a']],
    // Inside of a skill, it is one of the files.
    [{ 'skills/a/SKILL.md': skill('外側'), 'skills/a/examples/skill.md': '例' }, []],
    // The place is wrong as well, which has a warning already.
    [{ 'skills/skill.md': '' }, ['team/skills/skill.md']],
    [{ 'skills/在庫/count/skill.md': '', 'skills/在庫/order/SKILL.md': '' }, ['team/skills/在庫']],
  ];
  for (const [texts, expected] of cases) assert.deepEqual(noticed(texts), expected, Object.keys(texts).join());

  // The skill of an earlier layer stays in use, so its absence would not be seen otherwise.
  const parent = layer('company', { 'skills/count/SKILL.md': skill('会社版') });
  const child = composeSactyV1([parent, layer('team', lower)]);
  assert.equal(sources(child).count, 'company/skills/count/SKILL.md');
  assert.deepEqual(
    child.record.warnings.map((warning) => warning.source),
    ['team/skills/count'],
  );
});

test('folders without a skill are named in one warning, but not the files next to a skill', () => {
  const lost = composeSactyV1([
    layer('team', {
      'rules.md': '規約',
      'skills/count/references/table.csv': '',
      'skills/count/scripts/count.sh': '',
      'skills/org/order/SKILL.md': skill('発注する'),
      'skills/org/shared/table.csv': '',
    }),
  ]);
  assert.deepEqual(Object.keys(material(lost).skills), ['writing', 'order']);
  const [{ message, source }, ...others] = lost.record.warnings;
  assert.deepEqual([source, others], ['team/skills', []]);
  assert.match(message, /^SKILL\.md がない.*（skills\/count、skills\/org\/shared）/);

  const usual: Texts = {
    'skills/README.md': '説明',
    'skills/org/README.md': '説明',
    'skills/org/order/SKILL.md': skill('発注する'),
    'skills/org/order/references/table.md': '',
    'skills/later/.gitkeep': '',
    'skills/画像/logo.md': '',
  };
  assert.deepEqual(noticed(usual), []);

  // Without any guidance, the warning about the whole layer is enough.
  const application = composeSactyV1([layer('app', { 'skills/fire/index.js': '' })]);
  assert.deepEqual(
    application.record.warnings.map((warning) => warning.source),
    ['app'],
  );
  // A misnamed skill shows that the place is right.
  const misnamed = composeSactyV1([layer('team', { 'skills/count/skill.md': '' })]);
  assert.deepEqual(
    misnamed.record.warnings.map((warning) => warning.source),
    ['team/skills/count'],
  );
});

test('a name that no worker accepts stops, unless a later layer removes the skill', () => {
  for (const name of ['_draft', 'credentials', 'x'.repeat(64)]) {
    const parent = layer('company', { [`skills/${name}/SKILL.md`]: skill('説明') });
    assert.throws(
      () => composeSactyV1([parent]),
      (error) => error instanceof LayerError && error.message.startsWith(`company/skills/${name}/SKILL.md: `),
    );
    const child = layer('team', { 'sacty-context.yaml': `remove: {skills: [${name}]}` });
    assert.deepEqual(Object.keys(material(composeSactyV1([parent, child])).skills), ['writing']);
  }
  // Only the name of the skill itself reaches a worker.
  const group = layer('team', { 'skills/credentials/rotate/SKILL.md': skill('更新する') });
  assert.equal(sources(composeSactyV1([group])).rotate, 'team/skills/credentials/rotate/SKILL.md');
});

test('a skill without a readable description is still delivered', () => {
  const texts = {
    none: '手順だけ',
    broken: '---\ndescription: [\n---\n',
    number: '---\ndescription: 1\n---\n',
  };
  for (const [name, text] of Object.entries(texts)) {
    const composition = composeSactyV1([layer('team', { [`skills/${name}/SKILL.md`]: text })]);
    const found = material(composition).skills[name];
    assert.equal(found.text, text);
    assert.equal('description' in found, false);
    assert.equal(warned(composition, /説明（description）/).length, 1, name);
  }
  const windows = layer('team', { 'skills/a/SKILL.md': '---\r\ndescription: " 用途 "\r\n---\r\n' });
  assert.equal(material(composeSactyV1([windows])).skills.a.description, '用途');
});

test('a skill without any content is named instead of delivered', () => {
  const parent = layer('company', { 'skills/a/SKILL.md': skill('会社版') });
  for (const text of ['', ' \n']) {
    const composition = composeSactyV1([parent, layer('team', { 'skills/a/SKILL.md': text })]);
    assert.deepEqual(Object.keys(material(composition).skills), ['writing']);
    assert.deepEqual(use(composition, 'company/skills/a/SKILL.md'), ['replaced', 'team/skills/a/SKILL.md']);
    assert.deepEqual(use(composition, 'team/skills/a/SKILL.md'), [undefined, undefined]);
    assert.deepEqual(
      composition.record.warnings.map(({ source, message }) => [source, message.split('、')[0]]),
      [['team/skills/a/SKILL.md', '内容がないため']],
    );
  }
  // Its other files can still be of use.
  const files = { 'skills/a/SKILL.md': '', 'skills/a/table.csv': '1\n' };
  const { pack = {} } = composeSactyV1([layer('team', files)]);
  assert.ok('skills/a/table.csv' in pack);
});

test('settings without an effect are named, and a broken manifest stops with its place', () => {
  const unknown = 'lock: {skills: [a]}\nlocked: {rules: [a]}\nremove: {"a b": 1}\n';
  const composition = composeSactyV1([layer('team', { 'sacty-context.yaml': unknown })]);
  assert.deepEqual(
    composition.record.warnings.map(({ message }) => message.split(' は')[0]),
    ['lock', 'locked.rules', 'remove.（表示できない項目）'],
  );
  const template = layer('team', { 'sacty-context.yaml': '# extends: x\n\n' });
  assert.deepEqual(composeSactyV1([template]).record.warnings, []);

  for (const text of [
    'locked: 1',
    'locked: {skills: secret-word}',
    'remove: {skills: [null]}',
    'a: [secret-word',
  ]) {
    assert.throws(
      () => composeSactyV1([layer('team', { 'sacty-context.yaml': text })]),
      ({ message }: Error) => /^team\/sacty-context\.yaml: /.test(message) && !message.includes('secret-word'),
      text,
    );
  }
});

test('a layer without any guidance is named with advice, and nothing is guessed', () => {
  const nowhere = /読み取れる規約がこの場所にありません.*禁止は効きません.*sacty\.project\.yaml.*extends/;
  const other = layer('app', { 'README.md': '説明' }, { 'contexts/team/rules.md': 'unread' });
  const composition = composeSactyV1([other]);
  assert.deepEqual(
    warned(composition, nowhere).map(({ source }) => source),
    ['app'],
  );
  assert.deepEqual(composition.stages, composeSactyV1([]).stages);

  // Folders with the same names can belong to the application.
  const alike = layer('app', {}, { 'agents/worker.py': 'unread', 'rules/lint.js': 'unread' });
  assert.equal(warned(composeSactyV1([alike]), nowhere).length, 1);
  // The parent was expected to have rules, whatever the project adds.
  assert.deepEqual(
    warned(composeSactyV1([layer('company', {}), team]), nowhere).map(({ source }) => source),
    ['company'],
  );

  const placed: Texts[] = [
    { 'rules.md': '' },
    { 'skills/a/SKILL.md': skill('手順') },
    { 'skills/在庫/count/SKILL.md': skill('数える') },
    { 'sacty-context.yaml': 'extends: ../company\n' },
    { 'agents/claude/settings.json': '{}' },
  ];
  for (const texts of placed) {
    const found = composeSactyV1([company, layer('team', texts)]);
    assert.deepEqual(warned(found, nowhere), [], Object.keys(texts)[0]);
  }
});

test('nothing is lost silently if an entry is not a readable file', () => {
  const stopping: [Layer, string][] = [
    [layer('team', {}, { 'rules.md': 'link' }), 'team/rules.md'],
    [layer('team', {}, { 'rules.md': 'unread' }), 'team/rules.md'],
    [layer('team', {}, { skills: 'link' }), 'team/skills'],
    [layer('team', { 'skills/a/SKILL.md': skill('説明') }, { 'skills/a/x': 'link' }), 'team/skills/a/x'],
    [layer('team', { 'skills/a/SKILL.md': skill('説明') }, { 'skills/a/x': 'unread' }), 'team/skills/a/x'],
    [layer('team', {}, { 'skills/org': 'submodule' }), 'team/skills/org'],
    [layer('team', {}, { 'sacty-context.yaml': 'other' }), 'team/sacty-context.yaml'],
    [layer('team', { 'rules.md': 'a\0b' }), 'team/rules.md'],
    [layer('team', {}, { 'rules.md': { data: '/w==' } }), 'team/rules.md'],
  ];
  for (const [broken, place] of stopping) {
    assert.throws(
      () => composeSactyV1([broken]),
      (error) => error instanceof LayerError && error.message.startsWith(`${place}: `),
      place,
    );
  }
  const unrelated = layer('team', { 'rules.md': '規約' }, { 'app/vendor': 'submodule', 'docs/x': 'link' });
  assert.deepEqual(composeSactyV1([unrelated]).record.warnings, []);
});

test('a pointer of Git LFS stops only if its file is adopted, and tells the cause', () => {
  const guide = 'skills/a/SKILL.md';
  const image = 'skills/a/logo.png';
  const parent = layer('company', { [guide]: skill('会社版') }, { [image]: 'pointer' });
  const stopping: [Layer, string][] = [
    [parent, image],
    // The skill of an earlier layer must not silently take its place.
    [layer('company', {}, { [guide]: 'pointer' }), guide],
    [layer('company', {}, { 'rules.md': 'pointer' }), 'rules.md'],
    [layer('company', {}, { 'sacty-context.yaml': 'pointer' }), 'sacty-context.yaml'],
  ];
  const base = layer('base', { [guide]: skill('共通版'), 'rules.md': '共通' });
  for (const [broken, path] of stopping) {
    assert.throws(
      () => composeSactyV1([base, broken]),
      (error) => error instanceof LayerError && error.message.startsWith(`company/${path}: Git LFS`),
      path,
    );
  }

  const removed = composeSactyV1([parent, layer('team', { 'sacty-context.yaml': 'remove: {skills: [a]}' })]);
  assert.deepEqual(Object.keys(material(removed).skills), ['writing']);
  const replaced = composeSactyV1([parent, layer('team', { [guide]: skill('チーム版') })]);
  assert.equal(sources(replaced).a, `team/${guide}`);
  const locked = layer('base', { [guide]: skill('共通版'), 'sacty-context.yaml': 'locked: {skills: [a]}' });
  assert.equal(sources(composeSactyV1([locked, parent])).a, `base/${guide}`);
});

test('rules beyond the limit stop with the file that exceeds it', () => {
  const files = { 'rules/a.md': '短い', 'rules/b.md': 'あ'.repeat(90 * 1024) };
  assert.throws(() => composeSactyV1([layer('team', files)]), /^LayerError: team\/rules\/b\.md: .*256 KiB/);
});

test('references to skills that are not bundled come with advice', () => {
  const texts = {
    'rules.md': 'コミットの前に `git` スキルを読む。',
    'skills/report/SKILL.md': skill(
      '報告',
      '../writing/references/wording.md と ../review-dispatch/SKILL.md に従う',
    ),
  };
  const missing = composeSactyV1([layer('team', texts)]);
  assert.deepEqual(
    warned(missing, /同梱/).map(({ source, message }) => [source, message.split(' ')[1]]),
    [
      ['team/rules.md', 'git'],
      ['team/skills/report/SKILL.md', 'review-dispatch'],
      ['team/skills/report/SKILL.md', 'writing'],
    ],
  );

  const own = { 'skills/git/SKILL.md': skill('操作'), 'skills/writing/SKILL.md': skill('文章') };
  const partial = composeSactyV1([layer('company', own), layer('team', texts)]);
  assert.deepEqual(
    warned(partial, /同梱/).map(({ source }) => source),
    ['team/skills/report/SKILL.md'],
  );
  const words = layer('team', { 'rules.md': 'git で管理し、memory の使用量と diagram.drawio を確かめる。' });
  assert.deepEqual(composeSactyV1([words]).record.warnings, []);
});
