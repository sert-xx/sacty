import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ProjectReading, ProjectRefusal } from '@sacty/application/ports';
import { readDefinition } from '@sacty/config/definition';
import { parseGitUrl } from '@sacty/config/git-url';
import type { Config, Material } from '@sacty/contracts/config';
import { judgeChange } from '@sacty/domain/project/impact';
import type { ChangeJudgment } from '@sacty/domain/project/impact';

import type { OpenedProject } from '../../src/projects/access.js';
import { judgeTargets } from '../../src/projects/target.js';

// The judgment itself is tested in the domain. Here, the texts of a definition go
// through the rules of the preview, whose results it has to understand.

const registered = 'https://github.com/example/stock-context.git';
const shop = 'https://github.com/example/shop.git';
const project = 'version: 1\nname: 在庫管理\ncontext: {format: sacty-v1}\n';
const web = `  web: {repository: "${shop}", allowed_paths: [src], checks: [[node, --test]]}\n`;

const config: Config = {
  version: 1,
  defaults: {
    context: 'default',
    backend: 'local',
    agent: 'author',
    plan_agent: 'lead',
    review_agent: 'reviewer',
    timeout_seconds: 60,
    concurrency: 1,
    max_reworks: 1,
  },
  projects: {},
  registrations: { stock: registered },
  backends: { local: { kind: 'docker', image: 'worker:dev' } },
  environments: { nodejs: { image: 'node', selectable_checks: [['node', '--test']] } },
  providers: {},
  agents: {},
  git_access: { repositories: ['https://github.com/example/'] },
};

function read(targets: string, text = project): ProjectReading | ProjectRefusal {
  const encoder = new TextEncoder();
  const reading = readDefinition('stock', {
    project: encoder.encode(text),
    repositories: encoder.encode(`repositories:\n${targets}`),
  });
  if (reading.fault !== undefined) return { fault: reading.fault };
  const { definition, digest, warnings } = reading;
  const policy = { access: config.git_access, registered, shared: false };
  // Only a connection would need the sources.
  const opened = { name: 'stock', config, policy, definition } as OpenedProject;
  const material: Material = { rules: [{ source: 'rules.md', text: '在庫数は推測しない' }], skills: {} };
  return {
    definition: { url: registered, commit: 'd'.repeat(40), digest, definition },
    warnings,
    ...judgeTargets(opened),
    guidance: { snapshot: { stages: { plan: material }, digest: 'e'.repeat(64) } },
  };
}

function judge(before: string, after: string, broken?: string): ChangeJudgment {
  const next = read(after);
  assert.ok(next.fault === undefined);
  const sameRepository = (a: string, b: string): boolean => parseGitUrl(a).key === parseGitUrl(b).key;
  return judgeChange(read(before, broken), next, { config, sameRepository });
}

test('a removed line that widens the scope is told and not refused', () => {
  assert.deepEqual(judge(web, web), { impacts: [] });
  const { impacts, refusal } = judge(web, web.replace('allowed_paths: [src], ', ''));
  assert.deepEqual([impacts.length, impacts[0].kind, refusal], [1, 'loosened', undefined]);
  assert.match(impacts[0].message, /リポジトリ全体/);
});

test('a removed line that only widens what is fetched is told as well', () => {
  const narrow = web.replace('allowed_paths', 'source_paths: [src, test], allowed_paths');
  const { impacts, refusal } = judge(narrow, web);
  assert.deepEqual([impacts.length, impacts[0].kind, refusal], [1, 'loosened', undefined]);
  assert.match(impacts[0].message, /取得するのはリポジトリ全体です。今は src、test だけ/);
});

test('a target that moves past the limit of another one is told', () => {
  const other = web.replace('shop', 'depot');
  const depot = other.replace('web:', 'depot:').replace('allowed_paths', 'source_paths');
  const moved = other.replace('allowed_paths: [src], ', '');
  const { impacts, refusal } = judge(web + depot, moved + depot);
  assert.deepEqual([impacts.length, impacts[0].kind, refusal], [1, 'loosened', undefined]);
  assert.match(impacts[0].message, /変更後の Git を扱う今の対象では取得しない所も/);
});

test('a change that the rules of the operator would stop is refused with their reason', () => {
  const cases: [string, RegExp][] = [
    [web.replace('allowed_paths', 'environments: [typo], allowed_paths'), /typo は未登録/],
    // The environment has no check of its own, so nothing would be verified.
    [web.replace(', checks: [[node, --test]]', ''), /実行する検証がない/],
    [web.replace('example/shop', 'other/shop'), /git_access\.repositories/],
    [web.replace('[src]', '["*"]'), /allowed_paths/],
    [web + web.replace('web', 'copy'), /対象 web、copy: .*同じリポジトリ/],
  ];
  for (const [after, reason] of cases) {
    assert.match(judge(web, after).refusal ?? '', reason, after);
    // With the same fault in place, another correction is still possible.
    assert.equal(judge(after, after).refusal, undefined, after);
    assert.equal(judge(after, web).refusal, undefined, after);
  }
});

test('a new target can be proposed before the operator permits it', () => {
  const depot = '  depot: {repository: "https://github.com/other/depot.git", checks: [[node, --test]]}\n';
  const { impacts, refusal } = judge(web, web + depot);
  assert.equal(refusal, undefined);
  assert.deepEqual([impacts[0].kind, impacts[0].needs], ['gained', 'operator']);
});

test('a new target without a check can be proposed and says what its editor has to do', () => {
  const bare = '  depot: {repository: "https://github.com/example/depot.git"}\n';
  const { impacts, refusal } = judge(web, web + bare);
  assert.equal(refusal, undefined);
  assert.deepEqual([impacts[0].target, impacts[0].needs], ['depot', 'editor']);
  assert.match(impacts[0].message, /相談と調査だけ.*編集者が.*repositories\.yaml のその対象の checks に/);
  assert.doesNotMatch(JSON.stringify(impacts), /--test/);

  // A check that the operator has registered is all that was missing.
  const selected = judge(web, web + bare.replace('}', ', checks: [["node","--test"]]}'));
  assert.deepEqual([selected.impacts[0].target, selected.impacts[0].needs], ['depot', undefined]);
});

test('an unreadable definition can be repaired', () => {
  const { impacts, refusal } = judge(web, web, 'version: 1\nname: [\n');
  assert.equal(refusal, undefined);
  assert.equal(impacts[0].kind, 'gained');
});
