import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest, sha256 } from '@sacty/contracts/digest';
import type { DecisionRecord } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { Output, Task, Verification } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';
import { amendmentTarget } from '@sacty/domain/policy';

import { acceptImplementation } from '../../src/engine/implementation.js';
import { ApplicationError } from '../../src/errors.js';
import { evidence } from '../../src/evidence.js';
import { newTask } from '../support.js';
import {
  accept,
  authorId,
  base,
  createTurn,
  file,
  remoteSource,
  reply,
  type Setup,
  stored,
  verifiedVersion,
  versionOf,
} from './author-support.js';
import { unused } from './step-support.js';

const edit: Delta = { 'src/stock.mjs': file('second\n') };
const first = verifiedVersion({ 'src/stock.mjs': file('first\n') });
/** A person has asked to revise the current version. */
const requested: Partial<Task> = {
  ...first.task,
  guidance: '境界も確かめる',
  sent_back: [{ revision: 8, candidate_id: 'first', digest: first.content }],
};

test('an accepted change becomes a new version without any earlier evidence', async () => {
  const delta: Delta = { ...edit, 'src/stock.test.mjs': file('test\n') };
  const transition = await accept(
    {
      task: { ...first.task, guidance: '境界も直す', repair: '失敗を直す', amend_request: 'x', reports: {} },
      objects: first.objects,
    },
    reply(delta),
  );
  const { next, change } = transition;
  const content = digest(versionOf(delta));
  assert.deepEqual(next.candidate, {
    id: authorId,
    digest: content,
    paths: ['src/stock.mjs', 'src/stock.test.mjs'],
    test_indices: [1],
    added: 2,
    deleted: 0,
    summary: '下限を設けました',
  });
  assert.deepEqual([next.stage, next.state, next.after], ['verify', 'cleaning', 'queued']);
  assert.deepEqual(next.tried, [content]);
  for (const name of ['checks', 'checked', 'check_seal', 'reports', 'repair', 'guidance'] as const) {
    assert.equal(name in next, false, name);
  }
  assert.equal('amend_request' in next, false);
  assert.deepEqual(stored(transition), [`version/${authorId}`]);
  assert.equal(sha256(change.objects?.[0]?.data ?? ''), content);
});

const { input } = newTask();
const outside: [string, Setup, Delta][] = [
  ['the request', { task: { input: { ...input, allowed_paths: ['src/stock.mjs'] } } }, { 'src/sum.mjs': null }],
  ['the project', { project: { allowed_paths: ['src/stock.mjs'] } }, { 'src/sum.mjs': null }],
  ['the readable files', { project: { source_paths: ['src/stock.mjs'] } }, { 'src/sum.mjs': null }],
  ['the selected files', { task: { revision_paths: ['src/stock.mjs'] } }, { 'src/sum.mjs': null }],
  ['what a worker may define', {}, { '.github/workflows/ci.yml': file('on: push\n') }],
  [
    'a protected directory',
    { pinned: { reserved_dirs: { 'src/private': true } } },
    { 'src/Private': file('x') },
  ],
];
for (const [name, setup, extra] of outside) {
  test(`an edit outside ${name} is refused with the whole reply`, async () => {
    const transition = await accept(
      { ...setup, task: { ...first.task, ...setup.task }, objects: first.objects, diff: unused },
      reply({ ...edit, ...extra }),
    );
    const { next } = transition;
    assert.equal(next.problem?.code, 'scope');
    assert.equal(next.after, 'blocked');
    assert.deepEqual(next.candidate, first.task.candidate);
    assert.deepEqual(stored(transition), []);
  });
}

test('a fetched original is stored with the change, and only the manifest tells what is protected', async () => {
  const originals = { 'src/stock.mjs': base['src/stock.mjs'] };
  const accepted = await accept(remoteSource(), reply(edit, { originals }));
  assert.deepEqual(accepted.next.originals, { [authorId]: digest(originals) });
  assert.deepEqual(stored(accepted), [`original/${authorId}`, `version/${authorId}`]);

  await assert.rejects(accept(remoteSource(), reply(edit)), { code: 'snapshot' });
  const altered = { 'src/stock.mjs': file('altered\n') };
  await assert.rejects(accept(remoteSource(), reply(edit, { originals: altered })), { code: 'snapshot' });

  const hiding = await accept(remoteSource(), reply({ 'src/private': file('x') }));
  assert.equal(hiding.next.problem?.code, 'scope');
  assert.equal(hiding.next.originals, undefined);
});

test('a limit keeps the previous version and no draft of a single author', async () => {
  const limits: Setup[] = [
    { project: { max_files: 1 } },
    { project: { max_lines: 1 } },
    {
      diff: async () => {
        throw new Error('パッチの容量を超えました');
      },
    },
  ];
  for (const limit of limits) {
    const transition = await accept(
      { ...limit, task: first.task, objects: first.objects },
      reply({ ...edit, 'src/sum.mjs': file('second\n') }),
    );
    assert.equal(transition.next.problem?.code, 'scope');
    assert.deepEqual(transition.next.candidate, first.task.candidate);
    assert.equal(transition.next.merge, undefined);
    assert.deepEqual(stored(transition), []);
  }
});

test('altered evidence, a failed store and an interruption are never taken for a refused change', async () => {
  const altered = [evidence('version/first', versionOf(edit))];
  await assert.rejects(accept({ task: first.task, objects: altered }, reply(edit)), { code: 'snapshot' });

  const offline = async (): Promise<never> => {
    throw new StoreError('database');
  };
  await assert.rejects(accept({ diff: offline }, reply(edit)), { code: 'database' });

  const { deps, turn } = createTurn();
  await assert.rejects(acceptImplementation(deps, turn, reply(edit), AbortSignal.abort()), {
    name: 'AbortError',
  });
});

test('an automatic repair cannot bring back a stopped, refused or already tried version', async () => {
  const content = digest(versionOf(edit));
  const returns: [RegExp, Partial<Task>][] = [
    [/以前の差分に戻る/, { tried: [content] }],
    [/解除/, stoppedTrial(content)],
    [
      /修正を求められた版/,
      {
        sent_back: [
          { revision: 3, candidate_id: 'old', digest: content },
          { revision: 5, candidate_id: 'later', digest: 'other' },
        ],
      },
    ],
  ];
  for (const [reason, task] of returns) {
    const { next } = await accept({ task: { ...first.task, ...task }, objects: first.objects }, reply(edit));
    assert.equal(next.problem?.code, 'unchanged');
    assert.match(next.problem.message, reason);
    assert.match(next.problem.message, /未採用の実装報告「下限を設けました」/);
    assert.deepEqual(next.candidate, first.task.candidate);
  }

  // The version last sent back can be right after all. It is checked and judged again.
  const last = [{ revision: 3, candidate_id: 'old', digest: content }];
  const { next } = await accept(
    { task: { ...first.task, sent_back: last }, objects: first.objects },
    reply(edit),
  );
  assert.equal(next.candidate?.digest, content);
  assert.equal(next.stage, 'verify');
});

test('a reply without an edit answers a request of a person exactly once', async () => {
  const same: Delta = { 'src/stock.mjs': file('first\n') };
  for (const changes of [{}, same]) {
    const transition = await accept({ task: requested, objects: first.objects }, reply(changes));
    const { next, change } = transition;
    assert.equal(change.event.kind, 'revise_unchanged');
    assert.match(change.event.detail, /下限を設けました/);
    assert.deepEqual(next.candidate, { ...first.task.candidate, kept: 9, reply: '下限を設けました' });
    assert.equal(next.stage, 'observe');
    assert.deepEqual(next.checks, first.task.checks);
    assert.equal(next.guidance, undefined);
    assert.deepEqual(stored(transition), []);

    const again: Partial<Task> = { ...next, stage: 'implement', revision: 9, repair: '指摘を直す' };
    const repeated = await accept({ task: again, objects: first.objects }, reply(changes));
    assert.equal(repeated.next.problem?.code, 'unchanged');
  }
});

test('without a request or successful checks, a reply without an edit stops', async () => {
  const unverified: Partial<Task> = { ...requested };
  delete unverified.checked;
  for (const task of [first.task, unverified, { ...requested, ...stoppedTrial(first.content) }]) {
    const { next } = await accept({ task, objects: first.objects }, reply({}));
    assert.equal(next.problem?.code, 'unchanged');
    assert.equal(next.after, 'blocked');
    assert.equal(next.candidate?.kept, undefined);
    assert.equal(next.candidate?.reply, undefined);
  }
});

test('the reason for no edit does not outlast its version', async () => {
  const candidate = first.task.candidate && { ...first.task.candidate, kept: 7, reply: '以前の理由' };
  const { next } = await accept({ task: { ...first.task, candidate }, objects: first.objects }, reply(edit));
  assert.equal(next.candidate?.id, authorId);
  assert.deepEqual([next.candidate.kept, next.candidate.reply], [undefined, undefined]);
});

test('a reply without an edit continues with reviews or with the amended criteria', async () => {
  const reviewed = await accept(
    { task: { ...requested, agent_names: { implement: 'lead' } }, objects: first.objects },
    reply({}),
  );
  assert.equal(reviewed.next.stage, 'review');

  const amendments = [{ revision: 7, number: 2, after: '負の数を表示しない' }];
  const amended = await accept(
    {
      task: {
        ...first.task,
        amendments,
        direct_amendment: amendmentTarget(amendments, first.content),
      },
      objects: first.objects,
    },
    reply({}),
  );
  assert.equal(amended.change.event.kind, 'amend_unchanged');
  assert.equal(amended.next.direct_amendment, undefined);
});

test('neither a person nor the author can waive a missing check', async () => {
  const decision: DecisionRecord = {
    id: 'decision',
    candidate_id: 'first',
    digest: first.content,
    inputs: '',
    reports: {},
    judgment: { verdict: 'needs_check', action: '結合試験を追加する', responses: [] },
  };
  const setup: Setup = { task: { ...requested, decisions: [decision] }, objects: first.objects };
  const missing = await accept({ ...setup, events: ['needs_check'] }, reply({}));
  assert.deepEqual([missing.next.after, missing.next.stage], ['blocked', 'decide']);
  assert.equal(missing.next.problem?.code, 'needs_check');
  assert.match(missing.next.problem.message, /結合試験を追加する/);
  assert.equal(missing.change.event.kind, 'needs_check');
  // The decision after a recheck still needs the reason.
  assert.equal(missing.next.candidate?.reply, '下限を設けました');

  // A check that was added since then only waits for a decision.
  const added = await accept({ ...setup, events: ['needs_check', 'recheck'] }, reply({}));
  assert.equal(added.change.event.kind, 'revise_unchanged');

  const { deps, turn } = createTurn(setup);
  const events = async (): Promise<never> => {
    throw new StoreError('database');
  };
  await assert.rejects(acceptImplementation({ ...deps, store: { events } }, turn, reply({})), {
    code: 'database',
  });
});

test('a merged draft is completed, or kept if only a limit stops it', async () => {
  const draft: Delta = { 'src/stock.mjs': file('merged\n'), 'src/sum.mjs': file('merged\n') };
  const merge = { id: 'merged', digest: digest(draft), summary: '統合した内容' };
  const task: Partial<Task> = { merge, auto_planned: true, repair: '競合を解決する' };
  const objects = [evidence('merge/merged', draft)];

  const completed = await accept({ task, objects }, reply({}));
  assert.equal(completed.next.candidate?.digest, digest(versionOf(draft)));
  assert.equal(completed.next.merge, undefined);

  const extra: Delta = { 'src/extra.mjs': file('extra\n') };
  const held = await accept({ task, objects, project: { max_files: 2 } }, reply(extra));
  assert.equal(held.next.problem?.code, 'scope');
  assert.equal(held.next.candidate, undefined);
  assert.equal(held.next.merge?.digest, digest({ ...draft, ...extra }));
  assert.deepEqual(stored(held), [`merge/${authorId}`]);

  // The person has selected fewer files than the merged work contains.
  const selected = { ...task, revision_paths: ['src/stock.mjs'] };
  const refused = await accept({ task: selected, objects }, reply(edit));
  assert.equal(refused.next.problem?.code, 'scope');
  assert.deepEqual(refused.next.merge, merge);

  const altered = { ...task, merge: { ...merge, digest: 'other' } };
  await assert.rejects(accept({ task: altered, objects }, reply({})), { code: 'snapshot' });
});

test('only an author who has not started can ask, and nobody can turn the question into work', async () => {
  const question = reply({}, { question: '上限は何回にしますか' });
  const { next } = await accept({}, question);
  assert.deepEqual([next.after, next.problem?.code], ['blocked', 'planning_question']);
  assert.equal(next.auto_planned, true);
  await assert.rejects(
    accept({ task: first.task, objects: first.objects }, question),
    new ApplicationError('invalid', '利用者の選択は単独の実装を始める前にだけ確認できます'),
  );
});

test('a dependency keeps the unfinished work and is planned once', async () => {
  const report = reply(edit, { dependency: '共通の計算が必要です' });
  const transition = await accept({}, report);
  const { next } = transition;
  assert.equal(next.stage, 'replan');
  assert.deepEqual(next.work_order, { trigger: '共通の計算が必要です', completed: '下限を設けました' });
  assert.equal(next.merge?.digest, digest(edit));
  assert.equal(next.candidate, undefined);
  assert.deepEqual(stored(transition), [`merge/${authorId}`]);

  await assert.rejects(accept({ task: { auto_planned: true } }, report), { code: 'invalid' });
  const beyond = await accept({ project: { allowed_paths: ['src/sum.mjs'] } }, report);
  assert.equal(beyond.next.problem?.code, 'scope');
  assert.equal(beyond.next.merge, undefined);
});

test('formatting is recorded only if the environment and the version allow it', async () => {
  const formatting = { before: 'b'.repeat(64), after: digest(edit), count: 1 };
  const survey = { commit: 'c0ffee', files: 2, bytes: 10, tests: 0 };
  const environment = { name: 'node', image: 'worker', reason: '一致', survey };
  const pinned = { environment: { image: 'worker', format: 'biome' as const } };

  const { next } = await accept({ task: { environment }, pinned }, reply(edit, { formatting }));
  assert.deepEqual(next.environment?.formatting, [formatting]);

  const rules = verifiedVersion({ 'biome.json': file('{}\n') });
  const redefined: Setup = { task: { ...rules.task, environment }, objects: rules.objects, pinned };
  for (const setup of [{}, { task: { environment } }, redefined]) {
    await assert.rejects(accept(setup, reply(edit, { formatting })), { code: 'invalid' });
  }
});

/** A person has stopped the trial of this content. */
function stoppedTrial(content: string): { outputs: Output[]; verifications: Verification[] } {
  return {
    outputs: [{ ref: 'task@3', kind: 'trial', digest: 'trial', title: '試作', withdrawn: true }],
    verifications: [{ id: 'checked', revision: 2, candidate_id: 'old', digest: content, count: 1 }],
  };
}
