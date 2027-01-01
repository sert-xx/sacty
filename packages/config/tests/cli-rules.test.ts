import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Denial } from '@sacty/contracts/config';
import type { ContextWarning } from '@sacty/contracts/task';

import { readCliRules, readsCliFile } from '../src/cli-rules.js';
import type { CliLayer, CliRules } from '../src/cli-rules.js';

const settingsFile = 'agents/claude/settings.json';
const configFile = 'agents/codex/config.toml';
const hooksFile = 'agents/codex/hooks.json';
const ruleFile = 'agents/codex/rules/team.rules';
/** Stands for a secret that was pasted into a setting. */
const marker = 'synthetic-secret-0001';

/** The layers are named 1, 2 and so on. */
function read(...layers: CliLayer['files'][]): CliRules {
  return readCliRules(layers.map((files, index) => ({ name: String(index + 1), files })));
}

function claude(...settings: unknown[]): CliRules {
  return read(...settings.map((one) => ({ [settingsFile]: JSON.stringify(one) })));
}

/** The rules of Claude Code, which must all be reproducible. */
function rules(...deny: string[]): string[] {
  return claude({ permissions: { deny } }).denials.map((denial) => {
    assert.ok('rule' in denial, JSON.stringify(denial));
    return denial.rule;
  });
}

/** What stops a CLI, up to the explanation. */
function stops(denials: Denial[]): string[] {
  return denials.map((denial) => {
    assert.ok('unenforceable' in denial, JSON.stringify(denial));
    return `${denial.provider} ${denial.source} ${denial.unenforceable.split(': ')[0]}`;
  });
}

function subjects(warnings: ContextWarning[]): string[] {
  return warnings.map(({ message, source }) => `${source} ${message.split(': ')[0]}`);
}

function assertHidden(result: CliRules): void {
  assert.equal(JSON.stringify(result).includes(marker), false);
}

test('only files that can forbid something are read', () => {
  for (const path of [settingsFile, configFile, hooksFile, ruleFile]) {
    assert.equal(readsCliFile(path), true, path);
  }
  for (const path of [
    'agents/claude/.credentials.json',
    'agents/claude/CLAUDE.md',
    'agents/claude/agents/reviewer.md',
    'agents/codex/auth.json',
    'agents/codex/rules/README.md',
    'agents/codex/rules/old/team.rules',
    'rules.md',
  ]) {
    assert.equal(readsCliFile(path), false, path);
  }
});

test('files that only hold comments have no effect', () => {
  const comments = '# prefix_rule(pattern = ["npm", "test"], decision = "forbidden")\n';
  assert.deepEqual(read({ [configFile]: '# model = "x"\n', [ruleFile]: comments }), {
    denials: [],
    warnings: [],
  });
});

test('Claude Code keeps the denials of every layer and gains no permission', () => {
  const result = claude(
    {
      permissions: { allow: ['Bash(npm test)'], deny: ['Read(./.env)', 'Bash(git push:*)'] },
      env: { TOKEN: marker },
      apiKeyHelper: `/bin/${marker}`,
    },
    { model: marker, permissions: { deny: ['Read(.env)', 'WebFetch'], ask: ['Edit(docs/**)'] } },
  );
  const provider = 'claude';
  assert.deepEqual(result.denials, [
    { provider, source: `1/${settingsFile}`, rule: 'Read(.env)' },
    { provider, source: `1/${settingsFile}`, rule: 'Bash(git push:*)' },
    { provider, source: `2/${settingsFile}`, rule: 'WebFetch' },
    { provider, source: `2/${settingsFile}`, rule: 'Edit(docs/**)' },
  ]);
  assert.deepEqual(subjects(result.warnings), [
    `1/${settingsFile} permissions.allow`,
    `1/${settingsFile} env`,
    `1/${settingsFile} apiKeyHelper`,
    `2/${settingsFile} model`,
    `2/${settingsFile} permissions.ask`,
  ]);
  assertHidden(result);
});

test('denials use one notation for the same effect', () => {
  assert.deepEqual(rules('Read', 'Read(*)', 'Edit(**)', 'Bash(*)'), ['Read', 'Edit', 'Bash']);
  assert.deepEqual(rules('read(/secrets/**)', 'Read(./secrets/**)'), ['Read(secrets/**)']);
  assert.deepEqual(rules('Read(.)'), ['Read(**)']);
  assert.deepEqual(rules('Grep', 'Glob', 'Grep(src/x)'), ['Grep', 'Glob', 'Read(src/x)']);
  assert.deepEqual(rules('Write', 'Write(a.md)'), ['Write', 'Edit(a.md)']);
  assert.deepEqual(rules('mcp__docs__*', `WebFetch(domain:${marker})`), ['mcp__docs__*', 'WebFetch']);
  // An absolute pattern for any folder also reaches the workspace.
  assert.deepEqual(rules('Read(//**/.env)'), ['Read(//**/.env)', 'Read(**/.env)']);
});

test('a denial outside of the workspace is kept, and a warning tells whether it has an effect', () => {
  const absolute = /^permissions\.deny: 絶対パス（\/\/）の禁止は、実行先の同じ場所だけに効きます/;
  const unused = /^permissions\.deny: ホーム（~\/）と親フォルダー（\.\.\/）の禁止は使いません/;
  const cases: [string[], RegExp[]][] = [
    [['Read(//srv/**)', 'Edit(//opt/x)'], [absolute]],
    [['Read(~/notes/**)', 'Edit(../other/**)', 'Grep(~)'], [unused]],
    [
      ['Read(~/notes/**)', 'Read(//srv/**)'],
      [absolute, unused],
    ],
    // These also reach the workspace.
    [['Read(notes/**)', 'Read(//**/notes.md)', 'Read'], []],
  ];
  for (const [deny, expected] of cases) {
    const { denials, warnings } = claude({ permissions: { deny } });
    assert.equal(
      denials.some((denial) => 'unenforceable' in denial),
      false,
    );
    assert.equal(warnings.length, expected.length, deny.join());
    for (const [index, pattern] of expected.entries()) assert.match(warnings[index].message, pattern);
  }
  assert.deepEqual(rules('Read(~/notes/**)', 'Read(//srv/**)'), ['Read(~/notes/**)', 'Read(//srv/**)']);
});

test('Claude Code stops if a denial cannot be read or reproduced', () => {
  const cases: [unknown, string][] = [
    ['x', 'permissions'],
    [{ deny: 'Read' }, 'permissions.deny'],
    [{ ask: [1] }, 'permissions.ask[1]'],
    [{ deny: [`Read(${marker}`] }, 'permissions.deny[1]'],
    [{ deny: ['*'] }, 'permissions.deny[1]'],
    [{ deny: ['Skill(release)'] }, 'permissions.deny[1]'],
    [{ deny: ['Read(!a)'] }, 'permissions.deny[1]'],
    [{ deny: ['Read(a/../b)'] }, 'permissions.deny[1]'],
    [{ deny: ['Read(//*/x)'] }, 'permissions.deny[1]'],
    [{ denied: ['Read'] }, 'permissions.denied'],
    [{ [marker]: [] }, 'permissions.（表示できない項目）'],
  ];
  for (const [permissions, setting] of cases) {
    const result = claude({ permissions });
    assert.deepEqual(stops(result.denials), [`claude 1/${settingsFile} ${setting}`]);
    assertHidden(result);
  }
});

test('hooks before an operation stop the CLI unless a later layer removes them', () => {
  const before = { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: marker }] }] } };
  const stopped = claude(before, { hooks: { Stop: [{}] } });
  assert.deepEqual(stops(stopped.denials), [`claude 1/${settingsFile} hooks.PreToolUse`]);
  assert.deepEqual(subjects(stopped.warnings), [`2/${settingsFile} hooks.Stop`]);
  assertHidden(stopped);
  assert.deepEqual(claude(before, { hooks: { PreToolUse: [] } }).denials, []);
  assert.deepEqual(claude(before, { disableAllHooks: true }).denials, []);

  const file = read({ [hooksFile]: JSON.stringify(before) });
  assert.deepEqual(stops(file.denials), [`codex 1/${hooksFile} hooks.PreToolUse`]);
  const table = read({ [configFile]: '[[hooks.PreToolUse]]\nmatcher = "x"\n' });
  assert.deepEqual(stops(table.denials), [`codex 1/${configFile} hooks.PreToolUse`]);
});

test('a sandbox for commands becomes a denial of all commands', () => {
  const sandbox = { sandbox: { enabled: true } };
  assert.deepEqual(claude(sandbox, { sandbox: { network: {} } }).denials, [
    { provider: 'claude', source: `1/${settingsFile}`, rule: 'Bash' },
  ]);
  assert.deepEqual(claude(sandbox, { sandbox: { enabled: false } }).denials, []);
});

test('Codex reports discarded command rules and permissions without disclosing them', () => {
  const { denials, warnings } = read({
    [ruleFile]: `
# Comments, trailing commas and both kinds of quotes are usual.
prefix_rule(
    pattern = ["git", ["push", 'reset']],
    decision = "forbidden",
    match = [["git", "push"], "git reset"],
    justification = "${marker}",
)
prefix_rule(["rm", "-rf"], "prompt")
prefix_rule(pattern = ["npm", "test"], decision = "allow")
prefix_rule(pattern = ["ls"])
host_executable(name = "git", paths = ["/usr/bin/git"])
`,
  });
  const source = `1/${ruleFile}`;
  assert.deepEqual(denials, []);
  assert.match(warnings[0].message, /コマンド禁止を適用しません/);
  assert.deepEqual(
    warnings.map((entry) => entry.code),
    ['codex_commands_ignored', undefined],
  );
  assert.deepEqual(
    warnings.map((warning) => warning.source),
    [source, source],
  );
  assertHidden({ denials, warnings });
});

test('a rule file replaces the one with the same name and reports lost denials', () => {
  const forbidden = 'prefix_rule(pattern = ["rm"], decision = "forbidden")\n';
  const allowed = 'prefix_rule(pattern = ["ls"], decision = "allow")\n';
  const lost = read({ [ruleFile]: forbidden }, { [ruleFile]: '' });
  assert.deepEqual(lost.denials, []);
  assert.equal(lost.warnings.length, 1);
  assert.equal(lost.warnings[0].source, `2/${ruleFile}`);
  assert.match(lost.warnings[0].message, /コマンド禁止を適用しません/);
  assert.equal(lost.warnings[0].code, 'codex_commands_ignored');
  const asked = read({ [ruleFile]: 'prefix_rule(["ls"], "prompt")' }, { [ruleFile]: allowed });
  assert.equal(asked.warnings[0].code, 'codex_commands_ignored');
  assert.ok(read({ [ruleFile]: allowed }).warnings.every((item) => !item.code));
  const replacedHook = read({ [hooksFile]: '{}' }, { [hooksFile]: '{}' });
  assert.ok(replacedHook.warnings.every((item) => !item.code && !item.message.includes('コマンド禁止')));

  assert.equal(read({ [ruleFile]: forbidden }, { [ruleFile]: `# same\n${forbidden}` }).warnings.length, 1);
  const added = read({ [ruleFile]: forbidden }, { 'agents/codex/rules/other.rules': allowed });
  assert.equal(added.denials.length, 0);
  // The CLI never saw the first text, so it only leads to a warning.
  const repaired = read({ [ruleFile]: 'load(' }, { [ruleFile]: forbidden });
  assert.deepEqual(repaired.denials, []);
  assert.equal(repaired.warnings.length, 2);
});

test('the result does not depend on the order of the files', () => {
  const files: [string, string][] = [
    ['agents/codex/rules/b.rules', 'prefix_rule(["b"], "forbidden")'],
    ['agents/codex/rules/a.rules', 'prefix_rule(["a"], "forbidden")'],
    ['agents/codex/prompts/x.md', ''],
    ['agents/codex/notes.md', ''],
  ];
  assert.deepEqual(read(Object.fromEntries(files)), read(Object.fromEntries(files.toReversed())));
});

test('Codex stops at the line of a rule with an unknown effect', () => {
  const many = JSON.stringify(Array.from({ length: 17 }, (_, index) => `w${index}`));
  for (const rule of [
    'words = ["rm"]',
    'load("x.rules", "y")',
    '[prefix_rule(pattern = [x], decision = "forbidden") for x in ["rm"]]',
    `prefix_rule(pattern = ["${marker}"], decison = "forbidden")`,
    'prefix_rule(pattern = ["rm"], decision = "deny")',
    'prefix_rule(pattern = ["rm" + "x"], decision = "forbidden")',
    'prefix_rule(pattern = """rm""", decision = "forbidden")',
    'prefix_rule(pattern = [], decision = "forbidden")',
    'prefix_rule(pattern = [["rm", []]], decision = "forbidden")',
    'prefix_rule(pattern = ["rm"], decision = "forbidden"',
    `prefix_rule(pattern = [${many}, ${many}], decision = "forbidden")`,
    'network_rule(host = "example.com", protocol = "https", decision = "deny")',
  ]) {
    const result = read({ [ruleFile]: `# comment\n${rule}` });
    const [denial] = result.denials;
    assert.equal(result.denials.length, 1, rule);
    assert.ok('unenforceable' in denial, rule);
    assert.match(denial.unenforceable, /^2 行目/, rule);
    assertHidden(result);
  }
});

test('Codex settings are not used, and limits without an equivalent stop it', () => {
  const unused = read({
    [configFile]: `model = "${marker}"\nsandbox_mode = "read-only"\n[mcp_servers.docs]\nurl = "${marker}"\n`,
  });
  assert.deepEqual(unused.denials, []);
  assert.deepEqual(subjects(unused.warnings), [
    `1/${configFile} model`,
    `1/${configFile} sandbox_mode`,
    `1/${configFile} mcp_servers`,
  ]);
  assertHidden(unused);

  const limited = read({ [configFile]: 'default_permissions = "team"\n[permissions.team]\n' });
  assert.deepEqual(stops(limited.denials), [
    `codex 1/${configFile} default_permissions`,
    `codex 1/${configFile} permissions`,
  ]);
  const withoutShell = { [configFile]: 'features.shell_tool = false' };
  assert.deepEqual(stops(read(withoutShell).denials), [`codex 1/${configFile} features.shell_tool`]);
  assert.deepEqual(read(withoutShell, { [configFile]: 'features.shell_tool = true' }).denials, []);
});

test('environment variables warn about scripts and never lead to the settings of the operator', () => {
  const message =
    '引き継ぎません。この環境変数の設定は、担当にもスキルのスクリプトにも効かないため、スクリプトの結果が変わることがあります。運用設定にも代わりの項目はありません。必要な値は、引数かスキルの中のファイルから読むようにスクリプトを直してください。秘密の値は規約の Git に書かないでください';
  const result = read({
    [settingsFile]: JSON.stringify({ env: { EXAMPLE_MODE: marker }, model: 'x' }),
    [configFile]: `model = "x"\n[shell_environment_policy]\nset = { EXAMPLE_MODE = "${marker}" }\n`,
  });
  assert.deepEqual(result.denials, []);
  const [claudeVariables, claudeModel, codexModel, codexVariables] = result.warnings;
  assert.equal(result.warnings.length, 4);
  assert.deepEqual(claudeVariables, { source: `1/${settingsFile}`, message: `env: ${message}` });
  assert.deepEqual(codexVariables, {
    source: `1/${configFile}`,
    message: `shell_environment_policy: ${message}`,
  });
  // The other settings do have a place there.
  for (const { message: text } of [claudeModel, codexModel]) assert.match(text, /^model: .*運用設定/);
  // Even a name can tell what a project connects to.
  assert.doesNotMatch(JSON.stringify(result), /EXAMPLE_MODE/);
  assertHidden(result);
});

test('unreadable settings stop only their own CLI and stay out of the message', () => {
  const cases: [string, string, string | null][] = [
    ['claude', settingsFile, `{"${marker}"`],
    ['claude', settingsFile, '[1]'],
    ['claude', settingsFile, '{"permissions": {}, "permissions": {}}'],
    ['claude', settingsFile, null],
    ['claude', 'agents/claude', null],
    ['codex', configFile, `key = ${marker}`],
    ['codex', configFile, null],
    ['codex', hooksFile, `{"${marker}"`],
    ['codex', ruleFile, null],
    ['codex', 'agents/codex/rules', null],
  ];
  for (const [provider, path, text] of cases) {
    const result = read({ [path]: text });
    assert.deepEqual(
      result.denials.map((denial) => [denial.provider, denial.source, 'unenforceable' in denial]),
      [[provider, `1/${path}`, true]],
    );
    assert.deepEqual(result.warnings, []);
    assertHidden(result);
  }
  // Nothing below a link is known, so it stops both.
  assert.equal(read({ agents: null }).denials.length, 2);
});

test('other files are named once per entry without their content', () => {
  const { denials, warnings } = read({
    'agents/codex/auth.json': null,
    'agents/codex/prompts/a.md': null,
    'agents/codex/prompts/b.md': null,
    'agents/codex/rules/README.md': null,
    'agents/codex/line\nbreak': null,
    'agents/claude/CLAUDE.md': null,
  });
  assert.deepEqual(denials, []);
  assert.deepEqual(
    warnings.map(({ source }) => source),
    [
      '1/agents/claude/CLAUDE.md',
      '1/agents/codex/auth.json',
      '1/agents/codex/（表示できない名前）',
      '1/agents/codex/prompts',
      '1/agents/codex/rules/README.md',
    ],
  );
  assert.match(warnings[1].message, /認証情報は読み取りません/);
});

test('files of subagents are named, and their procedures belong into skills', () => {
  const procedures = '必要な手順は、スキルとして層の直下の skills/ に用意してください';
  const { denials, warnings } = read(
    {
      'agents/claude/agents/team/tester.md': null,
      'agents/claude/agents/reviewer.md': null,
      'agents/claude/agents/.gitkeep': null,
      'agents/codex/agents/helper.toml': null,
    },
    Object.fromEntries(['a', 'b', 'c\nd', 'e', 'f'].map((name) => [`agents/claude/agents/${name}.md`, null])),
    // A link in place of the folder hides the names.
    { 'agents/claude/agents': null },
  );
  assert.deepEqual(denials, []);
  const text = (names: string): string => `この場所のサブエージェントは渡しません${names}。${procedures}`;
  assert.deepEqual(warnings, [
    { source: '1/agents/claude/agents', message: text('（reviewer.md、team/tester.md）') },
    { source: '2/agents/claude/agents', message: text('（a.md、b.md、（表示できない名前） ほか 2 件）') },
    { source: '3/agents/claude/agents', message: text('') },
    { source: '1/agents/codex/agents', message: text('（helper.toml）') },
  ]);
});

test('subagents in the settings of Codex are named without their content', () => {
  const result = read({
    [configFile]: `
[agents]
max_threads = 4
[agents.code-reviewer]
description = "${marker}"
config_file = "${marker}.toml"
[agents.${marker}]
description = "x"
`,
  });
  assert.deepEqual(result, {
    denials: [],
    warnings: [
      {
        source: `1/${configFile}`,
        message:
          'agents: 引き継ぎません。サブエージェント（code-reviewer、（表示できない項目））の必要な手順は、スキルとして層の直下の skills/ に用意してください',
      },
    ],
  });
  assertHidden(result);
  // Limits alone define no subagent, so there is no procedure to move.
  const [limits] = read({ [configFile]: 'agents.max_threads = 4' }).warnings;
  assert.doesNotMatch(limits.message, /サブエージェント|skills/);
});
