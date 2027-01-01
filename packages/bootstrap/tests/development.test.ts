import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Ports } from '@sacty/application/ports';
import type { Service } from '@sacty/application/service';
import type { NewInput, Task } from '@sacty/contracts/task';
import type { Instructions, Manifest } from '@sacty/contracts/job';
import { digest } from '@sacty/contracts/digest';

import { ExecutionFailure } from '@sacty/application/engine/connection';
import { createProjects } from '@sacty/integrations/projects';
import { createSources } from '../src/sources.js';
import { loadSettings } from '../src/settings.js';
import { definition, place, url } from './registered-support.js';
import { git } from './support.js';
import { commitStock, connect, createWorker, criterion, visitor } from './worker-support.js';

const web = 'https://github.com/example/shop.git';
const app = 'https://git.example.org/team/app.git';
const editor = { ...visitor, id: 'editor', name: '確認担当' };
const input: NewInput = {
  project: 'stock',
  mode: 'ask',
  title: '在庫を表示する',
  request: '在庫がない商品も表示したい',
  criteria: [criterion],
};
const proposal = {
  goal: '在庫がない商品も表示する',
  approach: ['出庫後の残数を表示する'],
  criteria: [criterion],
  excludes: [],
  question: '',
};
const empty = { answer: '', evidence: [], assumptions: [], unknowns: [] };

async function fixture(t: TestContext) {
  const { dir, put } = await place(t);
  const code = join(dir, 'code');
  const other = join(dir, 'app');
  for (const copy of [code, other]) {
    await mkdir(join(copy, 'src'), { recursive: true });
    git(copy, 'init', '-q', '--template=', '--initial-branch=main');
    await commitStock(copy, '5\n');
  }
  const repositories = `repositories:
  web: {repository: "${web}", branch: main, allowed_paths: [src],features: qa}
  app: {repository: "${app}", branch: main}
`;
  await put({
    'sacty.project.yaml': definition,
    'rules.md': '在庫数は推測しない',
    'repositories.yaml': repositories,
  });
  const paths = { config: join(dir, 'operation.yaml'), state: join(dir, 'state') };
  const settings = `version: 1
defaults: {backend: local}
providers: {codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}}
backends: {local: {kind: docker, image: 'worker:test'}}
environments: {node: {image: 'worker:test', checks: [[node, --test]], selectable_checks: [[inspect-stock]]}}
git_access:
  repositories: ["${url}", "${web}", "${app}"]
  checkouts: {"${web}": "${code}", "${app}": "${other}"}
  features:
    stock:
      url: "${url}"
      profiles:
        qa:
          repository: "${web}"
          inspections: [{command: [inspect-stock], title: 在庫点検, scope: 出庫数, impact: 残数の誤り}]
`;
  const sent: string[] = [];
  const reads: Instructions[] = [];
  let issues = 0;
  const github: Ports['github'] = {
    issue: async () => {
      issues++;
      return {
        title: issues === 1 ? '在庫の表示' : '依頼後の変更',
        body: '在庫がない商品も表示したい',
        url: 'https://github.com/example/shop/issues/1',
        author: editor,
      };
    },
    publish: async ({ task }) => {
      sent.push(task.id);
      return 'https://github.com/example/shop/pull/1';
    },
    inspectPullRequest: async () => ({ head: 'a'.repeat(40), status: 'open', draft: true }),
  };
  const worker = createWorker();
  worker.stock = '0\n';
  worker.answer = ({ stage, input: job }) => {
    if (stage !== 'respond') return;
    reads.push(job);
    if (job.title === '点検') return { response: { ...empty, reason: '点検の依頼', inspect: true } };
    if (job.title === '調査')
      return {
        response: {
          ...empty,
          reason: '調査の依頼',
          answer: '残数は数量です。',
          unknowns: ['コードは未確認です'],
        },
      };
    return {
      response: {
        ...empty,
        reason: '在庫表示の変更を求めています',
        proposal: { ...proposal, approach: [job.notes_only ? '対象を決めて調べる' : '残数を0として表示する'] },
      },
    };
  };
  const start = async (source = settings, remote?: Ports['sources'], projects?: Ports['projects']) => {
    await writeFile(paths.config, source);
    const { config } = await loadSettings(paths, {
      HOME: dir,
      SACTY_PROJECTS_JSON: JSON.stringify({ stock: url }),
    });
    const opened = await connect(config, paths.state, worker.backend, {
      github,
      ...(remote && { sources: remote }),
      ...(projects && { projects }),
    });
    t.after(opened.close);
    return opened;
  };
  return { start, code, worker, reads, sent, put, repositories, settings, issues: () => issues };
}

async function answer(service: Service, request: NewInput = input, key = 'first') {
  const { id } = await service.create(request, key, visitor);
  await service.work(true);
  const task = await service.get(id);
  assert.ok(
    task.state === 'proposal' || task.state === 'delivered',
    JSON.stringify(task.problem ?? task.state),
  );
  return task;
}

async function preview(service: Service, task: Task, target = 'web') {
  const result = await service.develop(task.id, { revision: task.revision, target }, editor);
  assert.equal(result.kind, 'preview');
  return result;
}

async function bind(service: Service, task: Task, target = 'web') {
  const shown = await preview(service, task, target);
  const result = await service.develop(
    task.id,
    { revision: task.revision, target, preview: shown.preview },
    editor,
  );
  assert.equal(result.kind, 'prepared');
  return result.task;
}

test('an unassigned consultation obtains a new proposal and a draft on its original id', async (t) => {
  const { start, worker, reads, sent } = await fixture(t);
  const { service } = await start();
  const first = await answer(service);
  assert.equal(first.state, 'proposal');
  assert.ok(first.notes_only);
  assert.equal(reads[0].target_pending, true);
  const { id, revision } = first;
  const ref = first.outputs?.[0].ref;
  assert.ok(ref);
  const original = await service.artifact('stock', ref);
  const initial = await service.detail(id);
  assert.equal(initial.develop, 'plan');
  assert.equal(initial.standing?.code, 'work_conditions');
  assert.ok(!initial.actions.includes('approve'));
  await assert.rejects(service.act(id, { kind: 'approve', revision }, editor), { code: 'action' });
  await assert.rejects(service.develop(id, { revision }, editor), { code: 'invalid' });
  const shown = await preview(service, first);
  assert.ok(shown.reread);
  assert.equal(shown.conditions.draft, 'example/shop');
  assert.deepEqual(shown.conditions.allowed_paths, ['src']);
  assert.doesNotMatch(JSON.stringify(shown), /inspect-stock|SACTY_TEST_UNSET_KEY|operation.yaml/);
  assert.equal((await service.get(id)).revision, revision);
  assert.deepEqual(worker.stages, ['respond']);
  const pick = { revision, target: 'web', preview: shown.preview };
  await assert.rejects(service.develop(id, { ...pick, target: 'app' }, editor), { code: 'conflict' });
  const prepared = await service.develop(id, pick, editor);
  assert.equal(prepared.kind, 'prepared');
  assert.equal(prepared.task.state, 'queued');
  assert.equal(prepared.task.input.target, 'web');
  assert.equal(prepared.task.acts?.at(-1)?.by.id, editor.id);
  await assert.rejects(service.develop(id, pick, editor), { code: 'conflict' });
  assert.deepEqual(await service.artifact('stock', ref), original);
  await service.work(true);
  const current = await service.get(id);
  assert.equal(current.state, 'proposal', current.problem?.message);
  assert.deepEqual(worker.stages, ['respond', 'respond']);
  assert.equal(reads[1].mode, 'plan');
  assert.deepEqual(reads[1].previous_proposal, first.brief);
  assert.equal(current.created_by?.id, visitor.id);
  assert.equal(current.attempts?.length, 2);
  assert.equal(current.outputs?.length, 2);
  assert.notEqual(current.base, first.base);
  assert.deepEqual(sent, []);
  await service.act(
    id,
    { kind: 'revise', revision: current.revision, note: '表示のみを変えてください' },
    editor,
  );
  await service.work(true);
  const revised = await service.get(id);
  assert.equal(revised.state, 'proposal', revised.problem?.message);
  assert.equal(reads.at(-1)?.human_direction, '表示のみを変えてください');
  assert.ok(revised.brief);
  await service.act(
    id,
    { kind: 'approve', revision: revised.revision, brief: { ...revised.brief, goal: '残数0を表示' } },
    editor,
  );
  await service.work(true);
  const done = await service.get(id);
  assert.equal(done.state, 'published', JSON.stringify(done.problem ?? done.state));
  assert.deepEqual(sent, [id]);
  assert.equal(done.brief?.goal, '残数0を表示');
  assert.deepEqual(await service.artifact('stock', ref), original);
  assert.equal((await service.create(input, 'first', visitor)).id, id);
  assert.equal((await service.list(10)).length, 1);
});

test('selected target reuses a current proposal, stale code invalidates a preview and an approval', async (t) => {
  const { start, worker, code, put } = await fixture(t);
  const { service } = await start();
  const first = await answer(service, { ...input, target: 'web' });
  assert.equal((await preview(service, first)).reread, false);
  await assert.rejects(preview(service, first, 'app'), { code: 'scope' });
  const prepared = await bind(service, first);
  assert.equal(prepared.state, 'proposal');
  assert.deepEqual(worker.stages, ['respond']);
  await commitStock(code, '6\n');
  const approval = { kind: 'approve', revision: prepared.revision } as const;
  await assert.rejects(service.act(prepared.id, approval, editor), {
    code: 'scope',
    message: /作業条件の変更点/,
  });
  const refreshed = await preview(service, prepared);
  assert.deepEqual(refreshed.changed, ['base']);
  assert.ok(refreshed.reread);
  await put({ 'rules.md': '推測は避ける' });
  await assert.rejects(
    service.develop(prepared.id, { revision: prepared.revision, preview: refreshed.preview }, editor),
    { code: 'conflict' },
  );
  assert.deepEqual(await service.get(first.id), prepared);
  const retry = await bind(service, prepared);
  assert.equal(retry.state, 'queued');
  assert.deepEqual(retry.development?.changed, ['base', 'context']);
  await service.work(true);
  const current = await service.get(first.id);
  assert.equal(current.state, 'proposal', current.problem?.message);
  await assert.rejects(service.act(first.id, approval, editor), { code: 'conflict' });
  await service.act(first.id, { ...approval, revision: current.revision }, editor);
  await assert.rejects(service.act(first.id, { ...approval, revision: current.revision }, editor), {
    code: 'conflict',
  });
});

test('an issue retains its accepted wording and author, even if the source changes later', async (t) => {
  const { start, issues } = await fixture(t);
  const { service } = await start();
  const first = await answer(service, {
    project: 'stock',
    mode: 'ask',
    issue_url: 'https://github.com/example/shop/issues/1',
  });
  assert.equal(first.input.target, 'web');
  const prepared = await bind(service, first);
  assert.equal(issues(), 1);
  assert.equal(prepared.input.title, first.input.title);
  assert.equal(prepared.input.issue, 1);
  assert.equal(prepared.issue_author?.id, editor.id);
  assert.equal(prepared.created_by?.id, visitor.id);
  assert.equal(prepared.issue_url, first.issue_url);
});

test('a research answer ends immediately; an automatic inspection can use the registered checks on the same id', async (t) => {
  const { start, sent } = await fixture(t);
  const { service } = await start();
  const research = await answer(service, { ...input, title: '調査' });
  assert.equal(research.state, 'delivered');
  await assert.rejects(preview(service, research), { code: 'action' });
  const report = await answer(service, { ...input, title: '点検' }, 'inspection');
  assert.equal(report.state, 'delivered');
  assert.equal((await service.detail(report.id)).develop, 'inspect');
  await assert.rejects(preview(service, report, 'app'), { code: 'scope' });
  const prepared = await bind(service, report);
  assert.equal(prepared.stage, 'verify');
  await service.work(true);
  const current = await service.get(report.id);
  assert.equal(current.state, 'delivered', current.problem?.message);
  const { artifact } = await service.detail(report.id);
  assert.equal(artifact?.inspection?.items[0].status, 'pass');
  assert.deepEqual(sent, []);
});

test('a commit outside the read scope requires confirmation but no extra model call, across restarts', async (t) => {
  const { start, code, put, repositories, worker, sent } = await fixture(t);
  await put({
    'repositories.yaml': repositories.replace(
      'allowed_paths: [src]',
      'source_paths: [src], allowed_paths: [src]',
    ),
  });
  const first = await start();
  const prepared = await bind(first.service, await answer(first.service, { ...input, target: 'web' }));
  assert.equal(prepared.development?.base_revision, 0);
  const ref = prepared.outputs?.[0].ref;
  assert.ok(ref);
  await first.close();
  await writeFile(join(code, 'readme.md'), 'An unrelated note.');
  git(code, 'add', 'readme.md');
  git(code, 'commit', '-qm', 'Change an unrelated note');
  const { service } = await start();
  const shown = await preview(service, prepared);
  assert.equal(shown.reread, false);
  assert.deepEqual(shown.changed, ['base']);
  const confirmed = await bind(service, prepared);
  assert.notEqual(confirmed.base, prepared.base);
  assert.equal(confirmed.development?.base_revision, 0);
  assert.equal(confirmed.state, 'proposal');
  assert.equal((await service.artifact('stock', ref)).base, prepared.base);
  await service.act(confirmed.id, { kind: 'approve', revision: confirmed.revision }, editor);
  await service.work(true);
  const done = await service.get(confirmed.id);
  assert.equal(done.state, 'published', done.problem?.message);
  assert.deepEqual(sent, [confirmed.id]);
  assert.equal(worker.stages.filter((stage) => stage === 'respond').length, 1);
});

test('a narrower inherited scope is re-read and an explicit personal restriction is never widened', async (t) => {
  const { start, put, repositories } = await fixture(t);
  const { service } = await start();
  const inherited = await answer(service, { ...input, target: 'web' });
  const limited = await answer(
    service,
    { ...input, target: 'web', allowed_paths: ['src/stock.txt'] },
    'restricted',
  );
  await put({
    'repositories.yaml': repositories.replace('allowed_paths: [src]', 'allowed_paths: [src/stock.txt]'),
  });
  const narrowed = await preview(service, inherited);
  assert.deepEqual(narrowed.conditions.allowed_paths, ['src/stock.txt']);
  assert.ok(narrowed.reread && narrowed.changed.includes('scope'));
  const prepared = await bind(service, inherited);
  await service.work(true);
  const current = await service.get(prepared.id);
  assert.equal(current.state, 'proposal', current.problem?.message);
  await put({ 'repositories.yaml': repositories });
  const wider = await preview(service, current);
  assert.deepEqual(wider.conditions.allowed_paths, ['src']);
  assert.equal(wider.reread, true);
  const personal = await preview(service, limited);
  assert.deepEqual(personal.conditions.allowed_paths, ['src/stock.txt']);
  await put({
    'repositories.yaml': repositories.replace('allowed_paths: [src]', 'allowed_paths: [src/other]'),
  });
  await assert.rejects(preview(service, limited), { code: 'scope' });
  assert.deepEqual(await service.get(limited.id), limited);
});

test('two simultaneous confirmations cannot replace evidence or schedule two readings', async (t) => {
  const { start, worker } = await fixture(t);
  const { service } = await start();
  const first = await answer(service);
  const { revision, preview: token } = await preview(service, first);
  const decide = () =>
    service.develop(
      first.id,
      { revision, target: 'web', backend: 'local', environment: 'node', preview: token },
      editor,
    );
  const results = await Promise.allSettled([decide(), decide()]);
  assert.equal(
    results.filter((result) => result.status === 'fulfilled').length,
    1,
    JSON.stringify(results.map((item) => (item.status === 'rejected' ? String(item.reason) : 'ok'))),
  );
  const loser = results.find((result) => result.status === 'rejected');
  assert.equal(loser?.reason.code, 'conflict');
  await service.work(true);
  assert.deepEqual(worker.stages, ['respond', 'respond']);
  assert.equal((await service.get(first.id)).acts?.length, 1);
});

test('changing provider invalidates an approval and keeps the original attempt on the same id', async (t) => {
  const { start, settings, worker, sent } = await fixture(t);
  const before = await start();
  const first = await answer(before.service, { ...input, target: 'web' });
  const prepared = await bind(before.service, first);
  const original = prepared.attempts;
  assert.equal(original?.[0].agent.provider, 'codex');
  await before.close();
  const { service } = await start(settings.replace('providers: {codex:', 'providers: {claude:'));
  // The old sender has been disabled. Authorization for the old assignment ends before rechecking the proof.
  await assert.rejects(service.act(first.id, { kind: 'approve', revision: prepared.revision }, editor), {
    code: 'scope',
    message: /作業条件を再確認/,
  });
  const visible = await preview(service, prepared);
  assert.deepEqual(visible.changed, ['recipients']);
  assert.equal(visible.reread, false);
  assert.equal(visible.previous?.recipients[0]?.provider, 'codex');
  assert.equal(visible.conditions.recipients[0]?.provider, 'claude');
  assert.deepEqual(worker.stages, ['respond']);
  const ready = await bind(service, prepared);
  assert.deepEqual(ready.attempts, original);
  assert.equal(ready.state, 'proposal');
  await service.act(first.id, { kind: 'approve', revision: ready.revision }, editor);
  await service.work(true);
  const done = await service.get(first.id);
  assert.equal(done.state, 'published', JSON.stringify(done.problem));
  assert.ok(done.attempts?.slice(1).some(({ agent }) => agent.provider === 'claude'));
  assert.deepEqual(sent, [first.id]);
});

test('a former source of guidance still controls reuse of proposals that depended on it', async (t) => {
  const { put, start, settings, sent } = await fixture(t);
  const extra = 'https://github.com/example/shared-rules.git';
  await put({ 'rules.md': '以前の規約を確認してください' }, 'shared-rules');
  await put({ 'sacty.project.yaml': definition.replace('path: .', 'repo: "' + extra + '", path: .') });
  const trusted = await start(settings.replace('repositories: [', 'repositories: ["' + extra + '", '));
  const first = await answer(trusted.service, { ...input, target: 'web' });
  await put({ 'sacty.project.yaml': definition });
  const next = await bind(trusted.service, first);
  assert.equal(next.state, 'queued');
  await trusted.service.work(true);
  const latest = await trusted.service.get(first.id);
  assert.equal(latest.state, 'proposal', latest.problem?.message);
  assert.equal(latest.outputs?.length, 2);
  await trusted.close();
  const { service } = await start();
  await assert.rejects(preview(service, latest), { code: 'sharing' });
  await assert.rejects(service.act(first.id, { kind: 'approve', revision: latest.revision }, editor), {
    code: 'sharing',
  });
  for (const [i, answer] of (latest.outputs ?? []).entries()) {
    // A local archive remains readable. The result cannot authorize any further use.
    assert.ok(await service.artifact('stock', answer.ref));
    await assert.rejects(service.create({ ...input, from: [answer.ref] }, 'from-' + i, visitor), {
      code: 'sharing',
    });
  }
  assert.deepEqual(sent, []);
});

test('remote intake sends no source bytes, records a fresh manifest and re-reads an advanced branch', async (t) => {
  const { start, settings, worker, put, repositories } = await fixture(t);
  await put({
    'repositories.yaml': repositories.replace(
      'allowed_paths: [src]',
      'source_paths: [src], allowed_paths: [src]',
    ),
  });
  let head = '1'.repeat(40);
  const sources = createSources({
    resolve: async (repo, branch) => {
      assert.equal(repo, 'example/shop');
      assert.equal(branch, 'main');
      return head;
    },
    inventory: async () => [{ path: 'src/stock.mjs', oid: 'a'.repeat(40), size: 2 }],
    manifestFile: async () => assert.fail('intake tried to download code'),
  });
  const { service } = await start(
    settings.replace(/^ {2}checkouts: .*\n/m, '').replace('kind: docker,', 'kind: docker, workspace: task,'),
    sources,
  );
  worker.backend.load = async (_spec, source) => {
    assert.deepEqual(source.files, {});
    return { commit: source.commit, entries: {} };
  };
  const first = await answer(service);
  const loads: string[] = [];
  worker.backend.load = async (_spec, source) => {
    assert.equal(source.files, null);
    assert.deepEqual(source.paths, ['src']);
    assert.equal(source.github, 'example/shop');
    loads.push(source.commit);
    return {
      commit: source.commit,
      entries: { 'src/stock.mjs': { digest: 'a'.repeat(64), bytes: 2, lines: 1 } },
    };
  };
  const prepared = await bind(service, first);
  assert.equal(prepared.remote_source, true);
  assert.equal(prepared.base, head);
  await service.work(true);
  const current = await service.get(first.id);
  assert.equal(current.state, 'proposal', JSON.stringify(current.problem));
  assert.deepEqual(loads, [head]);
  assert.ok(current.manifest_digest);
  assert.equal((await preview(service, current)).reread, false);
  head = '2'.repeat(40);
  const moved = await preview(service, current);
  assert.equal(moved.reread, true);
  assert.deepEqual(moved.changed, ['base']);
  const changed = await bind(service, current);
  assert.equal(changed.manifest_digest, undefined);
  await service.work(true);
  const second = await service.get(first.id);
  assert.equal(second.state, 'proposal', JSON.stringify(second.problem));
  assert.equal(second.base, head);
  assert.notEqual(second.manifest_digest, current.manifest_digest);
  assert.deepEqual(loads, ['1'.repeat(40), head]);
});

test('after a missing image, a different environment can resume the same proposal before work starts', async (t) => {
  const { start, settings, worker, put, repositories } = await fixture(t);
  await put({
    'repositories.yaml': repositories.replace(
      'allowed_paths: [src]',
      'environments: [absent, node], allowed_paths: [src]',
    ),
  });
  const { service } = await start(
    settings.replace(
      'environments: {node:',
      "environments: {absent: {image: 'worker:absent', checks: [[node, --test]], selectable_checks: [[inspect-stock]]}, node:",
    ),
  );
  const first = await answer(service);
  const ensure = worker.backend.ensure;
  worker.backend.ensure = async () => {
    throw new ExecutionFailure('configuration', '作業イメージがありません');
  };
  async function select(task: Task, environment: string) {
    const request = { revision: task.revision, target: 'web', environment };
    const shown = await service.develop(task.id, request, editor);
    assert.equal(shown.kind, 'preview');
    assert.equal(shown.conditions.environment, environment);
    const started = await service.develop(task.id, { ...request, preview: shown.preview }, editor);
    assert.equal(started.kind, 'prepared');
    await service.work(true);
    return service.get(task.id);
  }
  const halted = await select(first, 'absent');
  assert.equal(halted.state, 'blocked', JSON.stringify(halted.problem));
  assert.equal((await service.detail(first.id)).develop, 'plan');
  worker.backend.ensure = ensure;
  const fixed = await select(halted, 'node');
  assert.equal(fixed.state, 'proposal', JSON.stringify(fixed.problem));
  assert.equal(fixed.input.environment, 'node');
  assert.equal(fixed.outputs?.length, 2);
  assert.deepEqual(worker.stages, ['respond', 'respond']);
});

test('withdrawing older guidance after verification blocks delivery and publication, even without from', async (t) => {
  const { put, start, settings, sent } = await fixture(t);
  const extra = 'https://github.com/example/shared-rules.git';
  await put({ 'rules.md': '以前の規約です' }, 'shared-rules');
  await put({ 'sacty.project.yaml': definition.replace('path: .', 'repo: "' + extra + '", path: .') });
  const trusted = await start(settings.replace('repositories: [', 'repositories: ["' + extra + '", '));
  const first = await answer(trusted.service, { ...input, target: 'web' });
  await put({ 'sacty.project.yaml': definition });
  await bind(trusted.service, first);
  await trusted.service.work(true);
  const plan = await trusted.service.get(first.id);
  const { id } = plan;
  await trusted.service.act(id, { kind: 'approve', revision: plan.revision }, editor);
  for (let i = 0; i < 90 && (await trusted.service.get(id)).state !== 'ready'; i++)
    await trusted.service.step(id);
  const ready = await trusted.service.get(id);
  assert.equal(ready.state, 'ready', JSON.stringify(ready.problem));
  assert.equal(ready.pr_first, true);
  assert.ok(await trusted.service.patch(id, true));
  assert.deepEqual(sent, []);
  await trusted.close();
  const { service } = await start();
  await assert.rejects(service.patch(id, true), { code: 'sharing' });
  await assert.rejects(service.act(id, { kind: 'publish', revision: ready.revision }, editor), {
    code: 'sharing',
  });
  assert.ok((await service.detail(id)).source_warning);
  assert.deepEqual(sent, []);
});

test('withdrawing an earlier plan stops its successor, without hiding the local record', async (t) => {
  const { start, worker } = await fixture(t);
  const { service } = await start();
  const first = await answer(service);
  const ref = first.outputs?.[0].ref;
  assert.ok(ref);
  await bind(service, first);
  await service.work(true);
  const next = await service.get(first.id);
  assert.equal(next.state, 'proposal');
  const latest = next.outputs?.at(-1)?.ref;
  assert.ok(latest);
  const held = await service.sharing(ref, next.revision, 'stop', editor);
  assert.ok(await service.artifact('stock', latest));
  const detail = await service.detail(first.id);
  assert.ok(detail.source_warning);
  assert.equal(detail.develop, undefined);
  assert.ok(!detail.actions.includes('approve'));
  await assert.rejects(service.act(first.id, { kind: 'approve', revision: held.revision }, editor), {
    code: 'action',
  });
  await assert.rejects(service.create({ ...input, from: [latest] }, 'new', visitor), { code: 'sharing' });
  const resumed = await service.sharing(ref, held.revision, 'resume', editor);
  assert.ok((await service.detail(resumed.id)).actions.includes('approve'));
  assert.deepEqual(worker.stages, ['respond', 'respond']);
});

test('a simultaneous code and operator change reports both reasons for rechecking', async (t) => {
  const { start, settings, code } = await fixture(t);
  const first = await start();
  const plan = await bind(first.service, await answer(first.service, { ...input, target: 'web' }));
  await first.close();
  await commitStock(code, '7\n');
  const { service } = await start(
    settings.replace('defaults: {backend: local}', 'defaults: {backend: local, timeout_seconds: 321}'),
  );
  const change = await preview(service, plan);
  assert.deepEqual(change.changed, ['base', 'settings']);
});

test('the project, intake and work confirmation disclose ignored rules once without their commands', async (t) => {
  const { start, put } = await fixture(t);
  const marker = 'do-not-reveal-example';
  await put({
    'agents/codex/rules/a.rules': `prefix_rule(["${marker}"], "forbidden")`,
    'agents/codex/rules/b.rules': `prefix_rule(["${marker}"], "prompt")`,
  });
  const { service } = await start();
  const project = await service.previewProject('stock');
  const warning = /コマンド禁止を適用しません/;
  assert.match(project.warnings?.[0] ?? '', warning);
  assert.equal(project.warnings?.filter((item) => warning.test(item)).length, 1);
  const first = await answer(service);
  const shown = await preview(service, first);
  assert.deepEqual(shown.conditions.notices, [project.warnings?.[0]]);
  const prepared = await bind(service, first);
  assert.deepEqual(prepared.development?.conditions.notices, shown.conditions.notices);
  const { history } = await service.detail(prepared.id);
  assert.match(history[0].detail, warning);
  assert.match(history.find((entry) => entry.kind === 'work_prepared')?.detail ?? '', warning);
  assert.ok(!JSON.stringify([project, shown, history]).includes(marker));
  await service.work(true);
  const revised = await service.get(first.id);
  assert.equal(revised.state, 'proposal');
  const check = await preview(service, revised);
  assert.deepEqual(check.changed, []);
  assert.deepEqual(check.conditions.notices, shown.conditions.notices);
  await service.act(first.id, { kind: 'approve', revision: revised.revision }, editor);
});

test('a changed implementation restriction is visible before the proposal is confirmed and in its history', async (t) => {
  const { start, put, settings } = await fixture(t);
  const { service } = await start(settings.replace('providers: {codex:', 'providers: {claude:'));
  const first = await answer(service);
  const was = await preview(service, first);
  assert.equal(was.conditions.notices, undefined);
  await put({ 'agents/claude/settings.json': JSON.stringify({ permissions: { deny: ['Edit(**)'] } }) });
  await assert.rejects(
    service.develop(first.id, { revision: first.revision, target: 'web', preview: was.preview }, editor),
    { code: 'conflict' },
  );
  const shown = await preview(service, first);
  assert.equal(shown.reread, true);
  const explanation = shown.conditions.implementation_stop;
  assert.match(explanation ?? '', /実装を始められません.*作業条件を再確認/);
  assert.doesNotMatch(explanation ?? '', /新しく依頼/);
  const next = await bind(service, first);
  const { history } = await service.detail(next.id);
  assert.match(history.find((entry) => entry.kind === 'work_prepared')?.detail ?? '', /実装を始められません/);
  await service.work(true);
  const locked = await service.detail(first.id);
  assert.equal(locked.task.state, 'proposal');
  assert.equal(locked.develop, 'plan');
  assert.equal(locked.standing?.code, 'work_conditions');
  assert.ok(!locked.actions.includes('approve'));
  assert.ok(locked.actions.includes('revise'));
  const revision = locked.task.revision;
  await assert.rejects(service.act(first.id, { kind: 'approve', revision }, editor), {
    code: 'scope',
    message: /作業条件を再確認/,
  });
  assert.deepEqual(await service.get(first.id), locked.task);
  await put({ 'agents/claude/settings.json': '{}' });
  const fresh = await preview(service, locked.task);
  assert.ok(fresh.changed.includes('context'));
  assert.equal(fresh.conditions.implementation_stop, undefined);
  assert.equal(fresh.reread, true);
  await bind(service, locked.task);
  await service.work(true);
  const fixed = await service.detail(first.id);
  assert.ok(fixed.actions.includes('approve'));
  assert.equal(fixed.task.outputs?.length, 3);
  await service.act(first.id, { kind: 'approve', revision: fixed.task.revision }, editor);
  await service.work(true);
  assert.equal((await service.get(first.id)).state, 'published');
});

test('a pinned legacy command requires one fresh reading even when the file has gone', async (t) => {
  const { start, settings } = await fixture(t);
  const actual = createProjects({ shared: false, secrets: async () => assert.fail('No credentials required') });
  // Only the older reader result is different. Use normal intake and immutable storage for both releases.
  const old = await start(settings, undefined, {
    ...actual,
    async resolve(...args) {
      const result = await actual.resolve(...args);
      if (!result.fault) {
        const { stages } = result.guidance.snapshot;
        stages.implement = {
          rules: [],
          skills: {},
          ...stages.implement,
          denials: [
            { provider: 'codex', source: 'stock/agents/codex/rules/policy.rules', command: ['hidden-word'] },
          ],
        };
        result.guidance.snapshot.digest = digest(stages);
      }
      return result;
    },
  });
  const task = await answer(old.service, { ...input, target: 'web' });
  await old.close();
  const { service } = await start();
  const shown = await preview(service, task);
  assert.equal(shown.reread, true);
  assert.ok(shown.changed.includes('context'));
  assert.match(shown.conditions.notices?.[0] ?? '', /コマンド禁止を適用しません/);
  assert.ok(!JSON.stringify(shown).includes('hidden-word'));
  await bind(service, task);
  await service.work(true);
  const renewed = await service.detail(task.id);
  assert.equal(renewed.task.outputs?.length, 2);
  assert.ok(renewed.actions.includes('approve'));
  assert.deepEqual((await preview(service, renewed.task)).changed, []);
  await service.act(task.id, { kind: 'approve', revision: renewed.task.revision }, editor);
  assert.equal((await service.get(task.id)).stage, 'implement');
});

test('a delivery from a GitHub workspace can be analyzed without loading the source or its context again', async (t) => {
  const { start, settings, worker, reads } = await fixture(t);
  const sources = createSources({
    resolve: async () => '1'.repeat(40),
    inventory: async () => [{ path: 'src/stock.mjs', oid: 'a'.repeat(40), size: 2 }],
    manifestFile: async () => assert.fail('unexpected download'),
  });
  const { service } = await start(
    settings.replace(/^ {2}checkouts: .*\n/m, '').replace('kind: docker,', 'kind: docker, workspace: task,'),
    sources,
  );
  const loads: string[] = [];
  worker.backend.load = async (_spec, source): Promise<Manifest> => {
    if (source.github) {
      loads.push(source.github);
      assert.equal(source.files, null);
      return {
        commit: source.commit,
        entries: { 'src/stock.mjs': { digest: 'a'.repeat(64), bytes: 2, lines: 1 } },
      };
    }
    loads.push('empty');
    assert.deepEqual(source.files, {});
    assert.equal(source.pack, undefined);
    return { commit: source.commit, entries: {} };
  };
  const original = worker.answer;
  worker.answer = (job) =>
    job.input.notes_only
      ? {
          response: {
            ...empty,
            reason: '根拠は不明です',
            answer: '再現条件を確認してください',
            unknowns: ['理由は未確定です'],
          },
        }
      : original?.(job);
  const task = await answer(service, { ...input, title: '調査', target: 'web', mode: 'research' });
  assert.equal(task.remote_source, true);
  assert.equal(reads.length, 1);
  const audit = await service.audit(task.id);
  assert.ok(audit?.scan);
  assert.deepEqual(audit.scan.gaps, []);
  await service.assess(
    task.id,
    { kind: 'report', delivery: audit.delivery.revision, revision: audit.revision, note: '件数が違います' },
    visitor,
  );
  await service.work(true, t.signal);
  const done = await service.audit(task.id);
  assert.equal(done?.advice?.state, 'received', JSON.stringify(done));
  assert.deepEqual(loads, ['example/shop', 'empty']);
  assert.equal((await service.get(task.id)).state, 'delivered');
});
