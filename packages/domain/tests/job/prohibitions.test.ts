import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Denial, ProviderName } from '@sacty/contracts/config';

import {
  commandProblem,
  consultable,
  forbidsChange,
  hides,
  readProhibitions,
  type Restricted,
} from '../../src/job/prohibitions.js';

const source = 'team/agents';

/** A text is a rule for Claude Code. */
function worker(rules: readonly (string | Denial)[], provider: ProviderName = 'claude'): Restricted {
  const denials = rules.map((rule): Denial =>
    typeof rule === 'string' ? { provider: 'claude', source, rule } : rule,
  );
  return { agent: { provider }, context: { denials } };
}

const patterns: [rule: string, hidden: string[], visible: string[]][] = [
  ['Read(./private/**)', ['private/a.txt', 'private/b/c.txt'], ['src/private.txt', 'src/private/a.txt']],
  ['Read(/private/notes/)', ['private/notes/a.txt'], ['private/a.txt', 'src/private/notes/a.txt']],
  ['Read(private)', ['private/a.txt', 'src/private/a.txt'], ['src/private.txt']],
  ['Read(*.csv)', ['a.csv', 'data/B.CSV'], ['csv/a.txt']],
  ['Read(**/keys/??.txt)', ['keys/ab.txt', 'src/keys/cd.txt'], ['keys/abc.txt', 'keys/deep/ab.txt']],
  ['Read(//**/plan.md)', ['plan.md', 'docs/plan.md'], ['plan.mdx']],
  ['Read(./a+b/**)', ['a+b/c.txt'], ['aab/c.txt']],
  ['Grep(./logs/**)', ['logs/a.txt'], ['src/logs.ts']],
  ['Edit(./private/**)', [], ['private/a.txt']],
  ['Read(~/private/**)', [], ['private/a.txt']],
  ['Read(../private/**)', [], ['private/a.txt']],
  ['Read(//private/**)', [], ['private/a.txt']],
  ['WebFetch(domain:example.invalid)', [], ['private/a.txt']],
];

test('a rule for reading hides the files of the project from its own CLI', () => {
  for (const [rule, hidden, visible] of patterns) {
    const names = [...hidden, ...visible];
    const seenBy = (provider: ProviderName): string[] => {
      const prohibitions = readProhibitions(worker([rule], provider));
      return names.filter((name) => !hides(prohibitions, name));
    };
    assert.deepEqual(seenBy('claude'), visible, rule);
    assert.deepEqual(seenBy('codex'), names, rule);
  }
});

test('a change is forbidden by a rule for editing and by one for reading', () => {
  const rules = ['Edit(./dist/**)', 'Write(./generated/**)', 'Read(./private/**)', 'Read(//etc/**)'];
  const names = ['dist/new.js', 'generated/a.ts', 'private/a.txt', 'etc/a.txt', 'src/dist.ts'];
  assert.deepEqual(
    names.filter((name) => forbidsChange(worker(rules), name)),
    ['dist/new.js', 'generated/a.ts', 'private/a.txt'],
  );
});

const table = 'skills/audit/table.csv';
const text = 'skills/audit/SKILL.md';
const files = { [table]: 1, [text]: 2 };

function readable(rules: readonly (string | Denial)[]): string[][] {
  const prohibitions = readProhibitions(worker(rules));
  return (['project', 'pack'] as const).map((origin) => Object.keys(consultable(prohibitions, files, origin)));
}

test('a rule for the workspace does not apply to a skill with the same path', () => {
  const all = [table, text];
  const cases: [rule: string, project: string[], pack: string[]][] = [
    ['Read(./skills/**)', [], all],
    ['Read(table.csv)', [text], all],
    ['Read(//guide/skills/audit/*.csv)', all, [text]],
    ['Read(//**/*.csv)', [text], [text]],
    ['Read(//tmp/**)', all, all],
    ['Edit(//**/*.csv)', all, all],
    ['Edit', all, all],
    ['Bash(cat:*)', all, all],
  ];
  for (const [rule, project, pack] of cases) assert.deepEqual(readable([rule]), [project, pack], rule);
});

test('a command is only left to the CLI in a form that a real one has refused', () => {
  const refused = [
    ['touch'],
    ['mkdir', '-p'],
    ['git', 'push'],
    ['python3.12', '-m'],
    ['ssh'],
    ['npm', 'run:x'],
  ];
  for (const command of refused) assert.equal(commandProblem(command), undefined, command.join(' '));

  for (const name of ['sh', 'bash', 'zsh', 'fish', 'pwsh', 'apply_patch']) {
    assert.match(commandProblem([name]) ?? '', /再現できません。$/, name);
  }
  const unknown = [
    ...[[], [''], ['marker', '-r', '-f'], ['/bin/marker'], ['./marker'], ['~/marker'], ['marker x'], ['mark*']],
    ...[
      ['A=1', 'marker'],
      ['x', ''],
      ['x', '*marker'],
      ['x', '$marker'],
      ['x', '"marker"'],
      ['x', 'marker\n'],
    ],
  ];
  for (const command of unknown) {
    const problem = commandProblem(command) ?? '';
    assert.match(problem, /確かめていません/, JSON.stringify(command));
    // A rule can hold a secret.
    assert.doesNotMatch(problem, /mark/);
  }
});

test('a consultation has read nothing if it could not start or had no tool for it', () => {
  const unenforceable = '操作前の hooks は使えません';
  const broken: Denial = { provider: 'claude', source, unenforceable };
  for (const rule of ['Read', 'Read(//**)', 'Glob', 'Grep(**)', 'Read(./[ab]/**)', broken]) {
    assert.deepEqual(readable([rule]), [[], []], JSON.stringify(rule));
  }
  const other: Denial[] = [
    { provider: 'codex', source, unenforceable },
    { provider: 'codex', source, command: ['cat'] },
  ];
  assert.deepEqual(readable(other), [
    [table, text],
    [table, text],
  ]);
});
