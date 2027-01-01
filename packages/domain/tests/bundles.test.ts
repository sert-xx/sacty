import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bundle, BundleRequest } from '@sacty/contracts/bundles';
import type { Task } from '@sacty/contracts/task';
import type { Source } from '@sacty/contracts/job';
import { digest } from '@sacty/contracts/digest';
import { index, validateSource, validateManifest } from '../src/job.js';
import { membersInOrder, parseBundle, approvePlan, coverage, selectedTests } from '../src/bundles/plan.js';
import { binding, done, summarize, proposalSeal } from '../src/bundles/progress.js';

const request: BundleRequest = {
  project: 'demo',
  title: 'Add a label',
  request: 'Keep the older representation valid',
  targets: [
    { target: 'web', role: 'change', after: ['api'] },
    { target: 'api', role: 'change' },
    { target: 'spec', role: 'reference' },
  ],
};
const check = {
  targets: ['api', 'web'],
  environment: 'node',
  checks: [['node', 'web/pair.js']],
  required: true,
};
const checks = [{ command: ['node', 'check.js'], exit: 0, output: 'ok', duration_ms: 1, truncated: false }];
const brief = {
  goal: 'Add a label',
  criteria: ['Old requests still work'],
  approach: ['Contract', 'Compatibility', 'Rollout'],
  excludes: [],
  question: '',
};
const approval = { brief, revision: 5, order: ['api', 'web'], by: { id: 'a', source: 'test', name: 'Ops' } };
function fixture() {
  const members = request.targets.map((item) => ({ ...item, id: item.target, base: 'a'.repeat(40) }));
  const bundle: Bundle = {
    members,
    approval,
    runners: Object.fromEntries(
      ['pair', 'apiSpec'].map((name) => [
        name,
        { image: 'pinned', reference: 'node', registration: 'allowed' },
      ]),
    ),
    results: [],
    combinations: { pair: check, apiSpec: { ...check, targets: ['api', 'spec'] } },
  };
  const tasks = members.map(
    ({ id, role, base }) =>
      ({
        id,
        member: { role, parent: 'group' },
        input: { target: id },
        base,
        agent_names: {},
        checks,
        check_seal: digest(checks),
        stage: 'review',
        revision: 1,
        ...(role === 'reference'
          ? { state: 'delivered', outputs: [{ kind: 'research' }] }
          : {
              state: 'published',
              pr_head: 'f'.repeat(40),
              published_url: 'https://github.com/a/' + id + '/pull/1',
              pr_status: 'open',
              checked: 'v1',
              candidate: { id: 'first', digest: 'v1' },
            }),
      }) as Task,
  );
  for (const name of Object.keys(bundle.combinations)) {
    const version = binding(bundle, name, tasks);
    assert.ok(version);
    bundle.results.push({
      name,
      ...version,
      status: 'pass',
      checks: check.checks.map((command) => ({ ...checks[0]!, command })),
      image: 'pinned',
      at: 1,
    });
  }
  return { bundle, tasks, web: tasks[0]!, api: tasks[1]!, spec: tasks[2]! };
}
test('the working order is independent of entry order, not of declared prerequisites', () => {
  assert.deepEqual(membersInOrder(parseBundle(request).targets), ['api', 'web']);
  for (const entry of [
    { target: 'WEB', role: 'change' },
    { target: 'api', role: 'reference' },
    { target: 'account', role: 'change', after: ['spec'] },
    { target: 'other', role: 'reference', environment: 'x' },
    { target: '../outside', role: 'change' },
    { target: 'more', role: 'change', command: 'echo' },
  ])
    assert.throws(() => parseBundle({ ...request, targets: [...request.targets, entry] }));
  assert.throws(() =>
    parseBundle({
      ...request,
      targets: [request.targets[0], { target: 'api', role: 'change', after: ['web'] }],
    }),
  );
  assert.throws(() => parseBundle({ ...request, targets: [request.targets[2]] }));
});
test('only mandatory tests connect changes, including transitively', () => {
  assert.ok(coverage(request.targets, { opt: { ...check, required: false } }));
  const tests = selectedTests(request.targets, {
    api: { ...check, targets: ['api', 'spec'] },
    web: { ...check, targets: ['spec', 'web'] },
    other: { ...check, targets: ['api', 'legacy'] },
  });
  assert.deepEqual(Object.keys(tests), ['api', 'web']);
  assert.equal(coverage(request.targets, tests), undefined);
});
test('an approved plan accounts for every change, including unresolved questions', () => {
  const { bundle, tasks } = fixture();
  const parent = { bundle, brief, input: {} } as unknown as Task;
  const input = { brief, revision: 1, order: ['web', 'api'] };
  assert.deepEqual(approvePlan(input, parent, tasks), input);
  for (const order of [['api'], ['web', 'web'], ['web', 'spec']])
    assert.throws(() => approvePlan({ ...input, order }, parent, tasks));
  assert.throws(() => approvePlan({ ...input, brief: { ...brief, approach: ['only one'] } }, parent, tasks));
  tasks[0]!.brief = brief;
  assert.deepEqual(approvePlan({ ...input, revisions: { web: brief } }, parent, tasks).revisions, {
    web: brief,
  });
  for (const revisions of [
    { web: { ...brief, question: 'different' } },
    { web: { ...brief, parallel: true } },
    { web: { ...brief, criteria: [] } },
    { spec: brief },
    { other: brief },
  ])
    assert.throws(() => approvePlan({ ...input, revisions }, parent, tasks));
  const seal = proposalSeal(tasks);
  tasks[0]!.brief = { ...brief, question: 'When?' };
  assert.notEqual(proposalSeal(tasks), seal);
  assert.throws(() => approvePlan(input, parent, tasks));
  assert.ok(approvePlan({ ...input, answer: 'After the API' }, parent, tasks));
});
test('one merge is not delivery, an edit invalidates only evidence using its version', () => {
  const { bundle, tasks, web, api } = fixture();
  assert.equal(summarize(bundle, tasks).next, 'api');
  api.pr_status = 'merged';
  const partial = summarize(bundle, tasks);
  assert.equal(partial.merged, 1);
  assert.equal(partial.next, 'web');
  assert.equal(done(partial), false);
  web.candidate!.id = 'second';
  const revised = summarize(bundle, tasks);
  assert.deepEqual(
    revised.tests.map((t) => t.status),
    ['stale', 'pass'],
  );
  assert.equal(revised.next, undefined);
  assert.equal(done(revised), false);
  web.pr_status = 'merged';
  assert.equal(done(summarize(bundle, tasks)), false);
  const version = binding(bundle, 'pair', tasks);
  assert.ok(version);
  bundle.results.push({ ...bundle.results[0]!, ...version });
  assert.equal(done(summarize(bundle, tasks)), true);
});
test('a stopped or changed revision, lost evidence or withdrawn research cannot authorize a pair', () => {
  const { bundle, tasks, web, spec } = fixture();
  for (const edit of [
    { state: 'blocked' },
    { pr_status: 'closed' },
    { pr_status: 'changed' },
    { pr_watch_failed: true },
    { checked: 'old' },
    { checks: [] },
    { outputs: [{ kind: 'trial', withdrawn: true }] },
  ])
    assert.equal(summarize(bundle, [{ ...web, ...edit } as Task, ...tasks.slice(1)]).verified, false);
  spec.outputs![0]!.withdrawn = true;
  assert.equal(summarize(bundle, tasks).verified, false);
});
test('optional checks can remain unverified, mandatory ones cannot', () => {
  const { bundle, tasks } = fixture();
  bundle.results[1]!.status = 'unavailable';
  assert.equal(summarize(bundle, tasks).verified, false);
  bundle.combinations.apiSpec!.required = false;
  assert.equal(summarize(bundle, tasks).verified, true);
});
const source: Source = {
  commit: 'a'.repeat(40),
  github: 'demo/api',
  files: null,
  paths: ['contract'],
  together: {
    root: 'api',
    others: [{ folder: 'web', github: 'demo/web', commit: 'b'.repeat(40), paths: ['client'] }],
  },
};
test('a combined workspace is remote, same-host and scoped separately per folder', () => {
  validateSource(source, true);
  assert.throws(() => validateSource(source, false));
  const item = source.together!.others[0]!;
  for (const variant of [
    { github: 'git.example.com/demo/web' },
    { folder: 'API' },
    { folder: '../app' },
    { commit: 'HEAD' },
    { paths: ['../'] },
    { files: {} },
  ]) {
    assert.throws(() =>
      validateSource({ ...source, together: { root: 'api', others: [{ ...item, ...variant }] } }, true),
    );
  }
  const file = { data: 'YQ==' };
  const manifest = index({
    commit: source.commit,
    files: { 'api/contract/a': file, 'web/client/b': file },
    excluded: 0,
  });
  validateManifest(manifest, source);
  assert.throws(() =>
    validateManifest(index({ commit: source.commit, files: { 'web/client/b': file }, excluded: 0 }), source),
  );
  assert.throws(() =>
    validateManifest(
      { ...manifest, entries: { ...manifest.entries, 'web/contract/a': manifest.entries['api/contract/a'] } },
      source,
    ),
  );
});

test('a success flag alone cannot replace the commands, tested versions or the approved image', () => {
  for (const alter of ['no image', 'image', 'changed ref', 'missing', 'different', 'failed']) {
    const { bundle, tasks } = fixture();
    const last = bundle.results[0]!;
    if (alter === 'no image') delete bundle.runners;
    if (alter === 'image') last.image = 'another';
    if (alter === 'changed ref') last.versions[0]!.base = 'b'.repeat(40);
    if (alter === 'missing') last.checks = [];
    if (alter === 'different') last.checks[0]!.command = ['node', 'other.js'];
    if (alter === 'failed') last.checks[0]!.exit = 1;
    const view = summarize(bundle, tasks);
    assert.equal(view.verified, false, alter);
    assert.equal(view.next, undefined);
  }
});
