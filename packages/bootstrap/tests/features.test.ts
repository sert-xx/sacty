import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { NewInput } from '@sacty/contracts/task';
import { digest } from '@sacty/contracts/digest';
import { InstructionMode } from '@sacty/contracts/job';

import { loadSettings } from '../src/settings.js';
import { definition, place, url } from './registered-support.js';
import { git } from './support.js';
import { commitStock, connect, createWorker, criterion, visitor } from './worker-support.js';

const code = 'https://git.example.org/team/app.git';
const probe = ['/usr/bin/node', 'probe.mjs'];
const check = ['node', '--test'];
const settings = `version: 1
defaults: {backend: local}
providers: {codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}}
backends: {local: {kind: docker, image: 'worker:test'}}
environments: {node: {image: 'worker:test', checks: [[node, --version]], selectable_checks: [[node, --test]]}}
`;
const details = 'title: 在庫テスト, scope: 出庫後の残数, impact: 表示がずれます';
const comparison = '{command: [/usr/bin/node, probe.mjs], input: 在庫の操作}';

async function runProject(t: TestContext, throughGit: boolean) {
  const { dir, put } = await place(t);
  const copy = join(dir, 'shop');
  await mkdir(join(copy, 'src'), { recursive: true });
  git(copy, 'init', '-q', '--template=', '--initial-branch=main');
  await commitStock(copy, '5\n');
  const paths = { config: join(dir, 'operation.yaml'), state: join(dir, 'state') };
  const env = { HOME: dir, SACTY_PROJECTS_JSON: JSON.stringify(throughGit ? { stock: url } : {}) };
  const registered = `git_access:
  repositories: ["${url}", "${code}"]
  checkouts: {"${code}": "${copy}"}
  features:
    stock:
      url: "${url}"
      profiles:
        stock-qa:
          repository: "${code}"
          inspections: [{command: [node, --test], ${details}}]
          comparison: ${comparison}
`;
  const direct = `projects:
  stock:
    path: "${copy}"
    environments: [node]
    checks: [[node, --test]]
    inspections: [{check: 1, ${details}}]
    comparison: ${comparison}
    carry_corrections: true
`;
  if (throughGit)
    await put({
      'sacty.project.yaml': definition,
      'rules.md': '在庫数は推測しない',
      'repositories.yaml': `repositories: {web: {repository: "${code}", branch: main, environments: [node], features: stock-qa}}\n`,
    });
  const worker = createWorker();
  worker.stock = '0\n';
  const measured: string[] = [];
  worker.answer = ({ input, probe_input, id, checks }) => {
    if (input.comparison && measured.length === 2)
      return {
        judgment: {
          verdict: 'pass',
          action: '両方の残数が同じことを確認しました',
          responses: [{ ref: 'comparison-1', use: 'dismiss', reason: '同一の操作で結果を維持しています' }],
        },
      };
    if (input.lens === 'counterexample')
      return { observation: { summary: '出庫後', signals: [], probe_input: '{"stock":1}' } };
    if (probe_input) {
      assert.deepEqual(checks, [probe]);
      measured.push(probe_input);
      return {
        checks: undefined,
        sample: {
          key: digest([InstructionMode.measure, id, probe, probe_input]),
          status: 'ok',
          value: '{"left":0}',
        },
      };
    }
    if (input.mode === 'inspect') {
      assert.deepEqual(checks, [check]);
      return {
        checks: [{ command: check, exit: 1, output: 'private detail', truncated: false, duration_ms: 1 }],
      };
    }
    return undefined;
  };
  const start = async (features = throughGit ? registered : direct) => {
    await writeFile(paths.config, settings + features);
    const { config } = await loadSettings(paths, env);
    const opened = await connect(config, paths.state, worker.backend);
    t.after(opened.close);
    return opened;
  };
  const input: NewInput = {
    project: 'stock',
    mode: 'inspect',
    title: '出庫後の残数を点検',
    ...(throughGit && { target: 'web' }),
  };
  return { input, start, registered, worker, measured };
}

for (const throughGit of [false, true]) {
  test(`${throughGit ? 'Git' : 'settings'}: inspection, verified correction and paired measurements`, async (t) => {
    const { input, start, measured } = await runProject(t, throughGit);
    const { service } = await start();
    if (throughGit) {
      const preview = await service.previewProject('stock');
      assert.deepEqual(preview.features?.web, {
        inspections: ['在庫テスト'],
        comparison: true,
        carry_corrections: true,
      });
      assert.doesNotMatch(JSON.stringify(preview), /probe\.mjs|private detail/);
    }
    const accepted = await service.create(input, 'inspection', visitor);
    await service.work(true);
    const found = await service.get(accepted.id);
    assert.equal(found.state, 'delivered', found.problem?.message);
    const ref = found.outputs?.[0].ref;
    assert.ok(ref);
    const artifact = await service.artifact('stock', ref);
    assert.equal(artifact.inspection?.items[0].status, 'difference');
    assert.doesNotMatch(JSON.stringify(artifact), /private detail|--test/);
    const repair = await service.create(
      { ...input, title: '点検で見つかった差を直す', mode: 'quick', criteria: [criterion], from: [ref] },
      'repair',
      visitor,
    );
    assert.equal(repair.carry_corrections, true);
    await service.work(true);
    const ready = await service.get(repair.id);
    assert.equal(ready.state, 'ready', ready.problem?.message);
    assert.deepEqual(measured, ['{"stock":1}', '{"stock":1}']);
    assert.deepEqual(
      ready.behavior?.map((item) => item.status),
      ['same'],
    );
    assert.ok(ready.checks?.some((item) => item.command[0].startsWith('点検 ')));
  });
}

test('new operations and title changes do not modify an accepted inspection', async (t) => {
  const { input, start, registered } = await runProject(t, true);
  const before = await start(registered.replace(`          comparison: ${comparison}`, ''));
  const accepted = await before.service.create(input, 'inspect', visitor);
  await before.close();
  const { service } = await start(
    registered
      .replace('在庫テスト', '新版')
      .replace(
        'inspections: [',
        'inspections: [{command: [node, --new], title: 新規, scope: 追加, impact: 変更}, ',
      )
      .replace(`url: "${url}"`, 'url: "git@github.com:example/stock-context.git"'),
  );
  await service.work(true);
  const done = await service.get(accepted.id);
  assert.equal(done.state, 'delivered', done.problem?.message);
  assert.equal(done.outputs?.[0].kind, 'inspect');
  const ref = done.outputs?.[0].ref;
  assert.ok(ref);
  const artifact = await service.artifact('stock', ref);
  assert.equal(artifact.inspection?.items.length, 1);
  assert.match(JSON.stringify(artifact.inspection), /在庫テスト/);
  assert.doesNotMatch(JSON.stringify(artifact.inspection), /新版|新規|--new/);
  assert.match((await service.previewProject('stock')).read_only?.web.message ?? '', /selectable_checks/);
});

test('withdrawn profile stops work but an unrelated question still opens', async (t) => {
  const { input, start, registered, worker } = await runProject(t, true);
  const first = await start();
  const { preview } = await first.service.previewProject('stock');
  const accepted = await first.service.create({ ...input, preview }, 'inspect', visitor);
  await first.close();
  const { service } = await start(registered.replace('stock-qa:', 'other:'));
  await service.step(accepted.id);
  const held = await service.get(accepted.id);
  assert.equal(held.state, 'blocked', held.problem?.message);
  assert.deepEqual(worker.stages, []);
  const shown = await service.previewProject('stock');
  assert.notEqual(shown.preview, preview);
  assert.match(shown.read_only?.web.message ?? '', /git_access.features/);
  await assert.rejects(service.create(input, 'new', visitor), { code: 'scope' });
  const ask = await service.create({ ...input, mode: 'ask' }, 'question', visitor);
  assert.equal(ask.stage, 'respond');
});
