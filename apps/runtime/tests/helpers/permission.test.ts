import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Denial, ProviderName } from '@sacty/contracts/config';
import type { Files } from '@sacty/contracts/worktree';
import { createFile } from '@sacty/system/worktree/files';

import { allowsHelpers } from '../../src/helpers/permission.js';

const source = 'team/agents';
const audit = 'skills/stock-audit/scripts/audit.mjs';
const node = '#!/usr/bin/env node';

/** A text is a rule for Claude Code, and a list is a command for Codex. */
type Rule = string | string[];

/** The skills with one helper, which starts with this line. */
function skills(line = node, path = audit): Files {
  return {
    'skills/stock-audit/SKILL.md': createFile(Buffer.from('在庫を調べる。\n')),
    // It cannot be run, so its first line does not count.
    'skills/stock-audit/old.py': createFile(Buffer.from('#!/usr/bin/python3\n')),
    [path]: createFile(Buffer.from(`${line}\nconsole.log('git push');\n`), true),
  };
}

/** Asks for the CLI of the first rule, unless another one is given. */
function allowed(rules: readonly Rule[], pack = skills(), provider?: ProviderName): boolean {
  const denials = rules.map((rule): Denial => {
    if (typeof rule === 'string') return { provider: 'claude', source, rule };
    return { provider: 'codex', source, command: rule };
  });
  const own = typeof rules[0] === 'string' ? 'claude' : 'codex';
  return allowsHelpers({ agent: { provider: provider ?? own }, context: { denials } }, pack);
}

test('rules for other commands leave the helpers to both CLIs', () => {
  assert.equal(allowed(['Bash(rm:*)', 'Bash(git push:*)', 'Read(private/**)']), true);
  assert.equal(allowed([['rm'], ['git', 'push'], ['curl']]), true);
  const others: Rule[] = [
    'Bash(git push --force *)',
    'Bash(/usr/bin/git push:*)',
    'Bash(git commit -m "node")',
    'Bash(rm -rf /:*)',
    'Bash(npm run test:unit)',
    'Bash(npm install node)',
    'Bash(ssh:*)',
    'Bash(sudo:*)',
    'Bash(sudo rm *)',
    'PowerShell',
    'WebFetch(domain:example.invalid)',
    'WebSearch',
    'Edit(./dist/**)',
    'mcp__stock__*',
    'mcp__sacty__lookup',
    ['docker', 'exec', 'app', 'sh'],
    ['sudo'],
  ];
  for (const rule of others) assert.equal(allowed([rule]), true, JSON.stringify(rule));
});

test('a rule for every command, a shell or the tool itself keeps the helpers out', () => {
  const rules: Rule[] = [
    ...['Bash', 'bash(*)', 'Bash()', 'Bash(**)', 'Bash(:*)'],
    ...['Bash(bash:*)', 'Bash(sh -c:*)', 'Bash(/bin/zsh *)', 'Bash(sudo bash:*)', 'Bash(eval sh *)'],
    ...['mcp__sacty_helper', 'mcp__sacty_helper__run', 'mcp__sacty_helper__*', 'mcp__*'],
    ...[['bash'], ['sh', '-c'], ['/bin/bash', '-lc'], ['env', 'sh']],
  ];
  for (const rule of rules) {
    assert.equal(allowed([rule]), false, JSON.stringify(rule));
    const harmless = typeof rule === 'string' ? 'Bash(git push:*)' : ['git', 'push'];
    assert.equal(allowed([harmless, rule]), false, JSON.stringify(rule));
  }
});

test('a rule for a helper or for what starts it counts in every notation', () => {
  const rules: Rule[] = [
    ...['Bash(node:*)', 'Bash(node --eval *)', 'Bash(NODE *)', 'Bash(nodejs:*)', 'Bash(node22 *)'],
    ...['Bash(/usr/local/bin/node:*)', 'Bash(env:*)', 'Bash(/usr/bin/env node *)', 'Bash(timeout 5 node *)'],
    ...[['node'], ['node', 'scripts/audit.mjs'], ['/usr/bin/env', 'node'], ['sudo', '-u', 'stock', 'node']],
    ...['Bash(./scripts/audit.mjs)', 'Bash(scripts/audit.mjs:*)', 'Bash(./scripts/Audit.mjs --all)'],
    ...['Bash(~/.claude/skills/stock-audit/scripts/audit.mjs *)', 'Bash(./scripts:*)', 'Bash(./scripts/:*)'],
    ...['Bash(bun ./scripts/audit.mjs:*)', 'Bash(bun "scripts/audit.mjs" *)'],
    ...[['./scripts/audit.mjs'], ['bun', 'run', 'audit.mjs']],
  ];
  for (const rule of rules) assert.equal(allowed([rule]), false, JSON.stringify(rule));
});

test('a rule for commands that cannot be read keeps the helpers out', () => {
  const rules: Rule[] = [
    ...['Bash(n*)', 'Bash(git*)', 'Bash(* push)', 'Bash(g?t push)', 'Bash("git" push)', 'Bash(\\git push)'],
    ...['Bash($TOOL push)', 'Bash(STAGE=1 git push)', 'Bash(-x)', 'Bash(git:*:*)', 'Bash(sudo * x)'],
    ...['Bash(git status && git push)', 'Bash(curl * | tee x)', 'Bash(echo `id`)', 'Bash(rm $(id))'],
    ...[['git push'], ['g*t'], ['sudo', '$TOOL'], ['nice', '-Sgit']],
  ];
  for (const rule of rules) assert.equal(allowed([rule]), false, JSON.stringify(rule));
});

test('the first line of a helper names what starts it', () => {
  const cases: [line: string, forbidden: string[], other: string[]][] = [
    ['#!/bin/sh', ['Bash(./scripts/audit.mjs)'], ['Bash(env:*)', 'Bash(node:*)']],
    ['#! /usr/bin/python3.12 -s', ['Bash(python:*)', 'Bash(python3 *)'], ['Bash(env:*)', 'Bash(node:*)']],
    ['#!/usr/bin/nodejs', ['Bash(node:*)'], ['Bash(env:*)']],
    ['#!/bin/busybox awk', ['Bash(busybox:*)', 'Bash(awk:*)'], ['Bash(env:*)']],
    [`${node}\r`, ['Bash(node:*)'], ['Bash(git push:*)']],
    ['#!/usr/bin/env -S node --import tsx', ['Bash(node:*)', 'Bash(tsx:*)'], ['Bash(git push:*)']],
    ['#!/usr/bin/env -S node --stack-size=4000', ['Bash(node:*)'], ['Bash(git push:*)']],
    ['#!/usr/bin/env -S MODE=x python3', ['Bash(python:*)'], ['Bash(node:*)']],
    // A program without an interpreter.
    ['\x7fELF', ['Bash(./scripts/audit.mjs)'], ['Bash(env:*)', 'Bash(node:*)']],
  ];
  for (const [line, forbidden, other] of cases) {
    const pack = skills(line);
    for (const rule of forbidden) assert.equal(allowed([rule], pack), false, `${line} ${rule}`);
    for (const rule of other) assert.equal(allowed([rule], pack), true, `${line} ${rule}`);
  }
});

test('a first line that cannot be read only matters under a rule for commands', () => {
  const lines = [
    '#!',
    '#!/usr/bin/env -Snode',
    '#!/usr/bin/env -vSnode',
    '#!/usr/bin/env --split-string=node',
    '#!/usr/bin/env -S "node" x',
  ];
  for (const line of lines) {
    assert.equal(allowed(['Bash(git push:*)'], skills(line)), false, line);
    assert.equal(allowed(['Read(private/**)', 'WebFetch'], skills(line)), true, line);
  }
});

test('a skill or helper named like another command does not widen its rule', () => {
  const pack = skills(node, 'skills/git/scripts/push');
  for (const rule of ['Bash(git push:*)', 'Bash(/usr/bin/git push:*)']) {
    assert.equal(allowed([rule], pack), true, rule);
  }
  for (const rule of ['Bash(./scripts/push:*)', 'Bash(bun scripts/push *)', 'Bash(skills/git:*)']) {
    assert.equal(allowed([rule], pack), false, rule);
  }
});

test('one forbidden helper keeps out all of them, because they can start each other', () => {
  const pack = { ...skills(), ...skills('#!/usr/bin/env ruby', 'skills/report/run.rb') };
  assert.equal(allowed(['Bash(ruby:*)'], pack), false);
  assert.equal(allowed(['Bash(ruby:*)']), true);
});

test('a rule only counts for its own CLI, and a missing pack cannot be judged', () => {
  assert.equal(allowed(['Bash', 'Read(//etc/**)'], skills(), 'codex'), true);
  assert.equal(allowed([['bash']], skills(), 'claude'), true);
  const without = (rule: string): boolean => {
    const denials: Denial[] = [{ provider: 'claude', source, rule }];
    return allowsHelpers({ agent: { provider: 'claude' }, context: { denials } }, undefined);
  };
  assert.equal(without('Read(private/**)'), true);
  assert.equal(without('Bash(git push:*)'), false);
});

test('a rule for the container or one that stops the CLI also stops the helpers', () => {
  for (const rule of ['Read(//etc/**)', 'Edit(//etc/**)', 'Skill(audit)', 'Bash(']) {
    assert.equal(allowed([rule]), false, rule);
  }
  const hooks: Denial = { provider: 'claude', source, unenforceable: 'hooks は実行できません' };
  assert.equal(
    allowsHelpers({ agent: { provider: 'claude' }, context: { denials: [hooks] } }, skills()),
    false,
  );
});
