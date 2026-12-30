import assert from 'node:assert/strict';
import { test } from 'node:test';

import { contextFile, decisionProject, layerIncludes, skillProject } from '../../src/context.js';

test('only documented names are context files', () => {
  for (const name of [
    'README.md',
    'context.yaml',
    'tools/mcp.yaml',
    'environments/references.yaml',
    'rules/style.md',
    'knowledge/constructor.md',
    'instructions/common.md',
    'instructions/implementation.md',
    'instructions/review.md',
    'skills/search/SKILL.md',
    'skills/group/search/SKILL.md',
    'decisions/app/stock.md',
  ]) {
    assert.equal(contextFile(name), true, name);
  }
  for (const name of [
    '',
    '.env',
    '.git/config',
    'secret.pem',
    '/rules.md',
    '../doc.md',
    'rules/.md',
    'rules/a/b.md',
    'rules/style.txt',
    'tools/exec.yaml',
    'tools/run.sh',
    'instructions/verify.md',
    'instructions/common.sh',
    'skills/SKILL.md',
    'skills/search/README.md',
    'skills/../../SKILL.md',
    'skills/a/b/c/d/e/f/g/SKILL.md',
    'knowledge/a/x.md',
  ]) {
    assert.equal(contextFile(name), false, name);
  }
});

test('a decision belongs to exactly the project in its path', () => {
  assert.equal(decisionProject('decisions/app/stock.md'), 'app');
  assert.equal(decisionProject('decisions/App/stock.md'), 'App');
  for (const name of [
    'decisions/x.md',
    'decisions//x.md',
    'decisions/../x.md',
    'decisions/*/x.md',
    'decisions/a/b/x.md',
    'decisions/a/x.yaml',
    'decisions/.git/x.md',
    'knowledge/decisions.md',
  ]) {
    assert.equal(decisionProject(name), undefined, name);
  }
  const skill = { text: '', locked: false };
  assert.equal(skillProject({ ...skill, source: 'team/decisions/app/stock.md' }), 'app');
  assert.equal(skillProject({ ...skill, source: 'team/knowledge/stock.md' }), undefined);
});

test('decisions are only part of a layer that enables them', () => {
  const layer = { name: 'team', ref: 'refs/heads/main' };
  assert.equal(layerIncludes(layer, 'rules/style.md'), true);
  assert.equal(layerIncludes(layer, 'decisions/app/stock.md'), false);
  assert.equal(layerIncludes({ ...layer, decisions: true }, 'decisions/app/stock.md'), true);
});
