import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Denial } from '@sacty/contracts/config';

import { composeSactyV1, filesToOpen, usesPath } from '../../src/sacty-v1.js';
import type { LayerEntry } from '../../src/sacty-v1.js';
import { layer, material, skill, warned } from './support.js';
import type { Texts } from './support.js';

const claude = 'agents/claude/settings.json';
const codex = 'agents/codex/rules/team.rules';

function denials(texts: Texts, others: Record<string, LayerEntry> = {}): Denial[] {
  return material(composeSactyV1([layer('team', texts, others)])).denials ?? [];
}

/** The CLIs that must not start. */
function stopped(texts: Texts, others: Record<string, LayerEntry> = {}): string[] {
  const found = denials(texts, others).filter((denial) => 'unenforceable' in denial);
  return [...new Set(found.map(({ provider }) => provider))];
}

test('unavailable features only keep their names', () => {
  const composition = composeSactyV1([
    layer('team', {
      'mcp.yaml': 'servers: {stock: {url: https://stock.example.org, headers: {Authorization: hidden-value}}}',
      'platforms.yaml':
        'platforms:\n  ticket: {upstream: https://ticket.example.org, auth: {secret: hidden-ref}}',
      'images.yaml': 'images: {node-pw: {run: [hidden-command]}}',
    }),
  ]);
  assert.deepEqual(material(composition).unavailable, [
    { kind: 'mcp', name: 'stock', source: 'team/mcp.yaml' },
    { kind: 'platform', name: 'ticket', source: 'team/platforms.yaml' },
    { kind: 'image', name: 'node-pw', source: 'team/images.yaml' },
  ]);
  assert.deepEqual(
    composition.record.warnings.map(({ source }) => source),
    ['team/mcp.yaml', 'team/platforms.yaml', 'team/images.yaml'],
  );
  assert.doesNotMatch(JSON.stringify(composition), /hidden|example\.org/);
});

test('later layers replace, remove and cannot change protected features', () => {
  const parent = layer('company', {
    'mcp.yaml': 'servers: {old: {url: a}, shared: {url: a}, fixed: {url: a}}',
    'sacty-context.yaml': 'locked: {mcp: [fixed]}',
  });
  const child = layer('team', {
    'mcp.yaml': 'servers: {shared: {url: b}, fixed: {url: b}}',
    'sacty-context.yaml': 'remove: {mcp: [old, fixed]}',
  });
  assert.deepEqual(
    material(composeSactyV1([parent, child])).unavailable?.map(({ name, source }) => [name, source]),
    [
      ['shared', 'team/mcp.yaml'],
      ['fixed', 'company/mcp.yaml'],
    ],
  );
});

test('a broken connection does not stop the work, and an empty one is not mentioned', () => {
  const broken: LayerEntry[] = ['link', 'unread', 'pointer', { data: '/w==' }];
  const texts = ['servers: [', 'server: {stock: {}}', 'servers: 1', 'servers: {"a b": {}}'];
  for (const entry of [...broken, ...texts.map((text) => ({ data: Buffer.from(text).toString('base64') }))]) {
    const composition = composeSactyV1([layer('team', { 'rules.md': '規約' }, { 'mcp.yaml': entry })]);
    const expected = [{ kind: 'mcp', source: 'team/mcp.yaml' }];
    assert.deepEqual(material(composition).unavailable, expected, JSON.stringify(entry));
    assert.equal(material(composition).rules.length, 2);
  }
  for (const text of ['', '# servers:\n#   docs: {}\n', 'servers:\n', 'servers: {}']) {
    const composition = composeSactyV1([layer('team', { 'mcp.yaml': text })]);
    assert.equal(material(composition).unavailable, undefined, text);
    assert.deepEqual(composition.record.warnings, []);
  }
});

test('Claude denies are fixed and dropped Codex commands and grants are explained', () => {
  const permissions = {
    deny: ['Read(./private/**)', 'Edit(docs/**)', 'Bash(curl *)', 'Grep', 'WebFetch'],
    allow: ['Bash(hidden-command)'],
  };
  const composition = composeSactyV1([
    layer('team', {
      [claude]: JSON.stringify({ permissions, model: 'hidden-model' }),
      [codex]: 'prefix_rule(pattern=["git", ["push", "fetch"]], decision="forbidden")\n',
    }),
  ]);
  const rules = ['Read(private/**)', 'Edit(docs/**)', 'Bash(curl *)', 'Grep', 'WebFetch'];
  assert.deepEqual(material(composition).denials, [
    ...rules.map((rule) => ({ provider: 'claude', source: `team/${claude}`, rule })),
  ]);
  assert.deepEqual(
    composition.record.warnings.map(({ source, message }) => [source, message.split(':')[0]]),
    [
      [`team/${claude}`, 'permissions.allow'],
      [`team/${claude}`, 'model'],
      [`team/${codex}`, 'Sacty は Codex のコマンド禁止を適用しません。必要な制限は実行環境で設定してください'],
      [
        `team/${claude}`,
        '禁止の指定は Claude だけに適用します。Codex でも必要な制限は実行環境で設定してください',
      ],
    ],
  );
  assert.doesNotMatch(JSON.stringify(composition), /hidden/);
});

test('subagents are named in the record and never become skills', () => {
  const guidance: Texts = { 'rules.md': '規約', 'skills/check/SKILL.md': skill('確認の手順') };
  const subagents: Texts = {
    'agents/claude/agents/reviewer.md': '---\nname: hidden-name\ntools: Bash\n---\nhidden-procedure\n',
    'agents/codex/agents/reviewer.toml': 'developer_instructions = "hidden-procedure"\n',
  };
  assert.deepEqual([...filesToOpen(Object.keys(subagents))], []);

  const composition = composeSactyV1([layer('team', { ...guidance, ...subagents })]);
  const without = composeSactyV1([layer('team', guidance)]);
  assert.deepEqual(composition.stages, without.stages);
  assert.deepEqual(composition.record.items, without.record.items);
  assert.deepEqual(
    warned(composition, /サブエージェント.*skills\//).map(({ source, message }) => [
      source,
      /（(.+?)）/.exec(message)?.[1],
    ]),
    [
      ['team/agents/claude/agents', 'reviewer.md'],
      ['team/agents/codex/agents', 'reviewer.toml'],
    ],
  );
  assert.doesNotMatch(JSON.stringify(composition), /hidden/);
});

test('a prohibition for one CLI is pointed out, unless the other one is stopped', () => {
  const deny = '{"permissions":{"deny":["WebFetch"]}}';
  const only = composeSactyV1([layer('team', { [claude]: deny })]);
  assert.deepEqual(
    warned(only, /Claude だけ/).map(({ source }) => source),
    [`team/${claude}`],
  );
  const other = composeSactyV1([
    layer('team', { [codex]: 'prefix_rule(pattern=["curl"], decision="forbidden")' }),
  ]);
  assert.equal(warned(other, /コマンド禁止を適用しません/).length, 1);
  const without = composeSactyV1([layer('team', { [claude]: deny, [codex]: 'for x in y' })]);
  assert.deepEqual(without.record.warnings, []);
});

test('a prohibition without an effect never seems to be in force', () => {
  const unused = '{"permissions":{"deny":["Read(~/notes/**)","Edit(../other/**)"]}}';
  const alone = composeSactyV1([layer('team', { [claude]: unused })]);
  assert.equal(material(alone).denials?.length, 2);
  assert.equal(alone.record.warnings.length, 1);
  assert.match(alone.record.warnings[0].message, /使いません.*効きません/);

  // It does not count as the counterpart of a rule for the other CLI either.
  const rule = 'prefix_rule(pattern=["curl"], decision="forbidden")';
  const other = composeSactyV1([layer('team', { [claude]: unused, [codex]: rule })]);
  assert.deepEqual(
    warned(other, /コマンド禁止を適用しません/).map(({ source }) => source),
    [`team/${codex}`],
  );
});

test('unreadable settings only stop their own CLI', () => {
  assert.deepEqual(stopped({ [claude]: '{' }), ['claude']);
  assert.deepEqual(stopped({}, { [claude]: 'unread' }), ['claude']);
  assert.deepEqual(stopped({ [codex]: 'for x in y' }), ['codex']);
  assert.deepEqual(stopped({}, { 'agents/claude': 'link' }), ['claude']);
  assert.deepEqual(stopped({}, { 'agents/codex/rules': 'link' }), ['codex']);
  assert.deepEqual(stopped({}, { agents: 'submodule' }), ['claude', 'codex']);
  assert.deepEqual(stopped({}, { 'agents/codex/auth.json': 'unread', 'agents/claude/CLAUDE.md': 'link' }), []);
});

test('settings in Git LFS only stop their own CLI and tell the cause', () => {
  for (const [path, provider] of [
    [claude, 'claude'],
    [codex, 'codex'],
  ]) {
    const [denial, ...others] = denials({}, { [path]: 'pointer' });
    assert.deepEqual([denial.provider, denial.source, others], [provider, `team/${path}`, []]);
    assert.ok('unenforceable' in denial && denial.unenforceable.includes('Git LFS'), path);
  }
});

test('too many combinations in one prohibition stop instead of being cut', () => {
  const choices = `[${Array.from({ length: 17 }, (_, index) => `"w${index}"`).join(', ')}]`;
  const rule = (words: string) => ({ [codex]: `prefix_rule(pattern=[${words}], decision="forbidden")` });
  assert.equal(denials(rule(`"git", ${choices}`)).length, 0);
  assert.deepEqual(stopped(rule(`${choices}, ${choices}`)), ['codex']);
});

test('only paths of the format are used', () => {
  const used = [
    'sacty-context.yaml',
    'rules.md',
    'rules',
    'skills/org',
    'agents/codex/config.toml',
    'mcp.yaml',
  ];
  const unused = ['README.md', 'app/vendor', 'docs/rules.md', 'rules.md/x', 'skills/org/.git', 'skills.md', ''];
  assert.deepEqual(used.filter(usesPath), used);
  assert.deepEqual(unused.filter(usesPath), []);
});

test('files that are not needed stay closed', () => {
  const needed = [
    'agents/claude/settings.json',
    'agents/codex/rules/team.rules',
    'mcp.yaml',
    'rules.md',
    'sacty-context.yaml',
    'skills/a/x/SKILL.md',
    'skills/a/x/references/table.csv',
  ];
  const closed = [
    'README.md',
    'agents/claude/.credentials.json',
    'agents/codex/auth.json',
    'rules/old.md',
    'skills/README.md',
    'skills/a/x/.env',
    'skills/a/x/deploy.key',
    'skills/b/x/SKILL.md',
    'skills/credentials/SKILL.md',
  ];
  assert.deepEqual([...filesToOpen([...closed, ...needed])].sort(), needed);

  // Keeping them closed is enough for a composition.
  const texts: Texts = {
    ...Object.fromEntries(needed.map((path) => [path, ''])),
    'skills/a/x/SKILL.md': skill('説明'),
    'agents/claude/settings.json': '{}',
  };
  const others = Object.fromEntries(
    closed.filter((path) => path !== 'skills/credentials/SKILL.md').map((path) => [path, 'unread' as const]),
  );
  const { skills } = material(composeSactyV1([layer('team', texts, others)]));
  assert.deepEqual(Object.keys(skills), ['writing', 'x']);
});
