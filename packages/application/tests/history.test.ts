import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Answer, Check } from '@sacty/contracts/job';
import type { DecisionRecord, Reports, Signal } from '@sacty/contracts/policy';
import { StoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type { Candidate, CheckRecord, Lookup, Task, Verification, Version } from '@sacty/contracts/task';
import { bindObservation, observerLenses } from '@sacty/domain/policy';
import { judgmentBasis, target } from '@sacty/domain/task';
import { failureFingerprint } from '@sacty/domain/verification';

import { evidence } from '../src/evidence.js';
import { entries, original, recall, recordedChecks } from '../src/history.js';
import { openTasks } from '../src/tasks.js';
import { memoryStore, newTask } from './support.js';

const request = { key: 'key', input_hash: 'hash' };
const event = { kind: 'saved', detail: '' };
const before = '在庫がなければ 0 を表示する';
const after = '在庫がなければ欠品と表示する';
const failure = `FAIL 在庫\n${'検'.repeat(400)}非表示の行で ItemValue が不足\n`;
const signal: Signal = {
  file: 'src/stock.ts',
  line: 12,
  fact: '別サービスにも対応する案',
  impact: '連携先が増える',
  uncertainty: '',
};

function check(output: string, exit = 0): Check {
  return { command: ['npm', 'test'], exit, output, truncated: false, duration_ms: 1 };
}

function change(id: string, text: string): { candidate: Candidate; object: StoredObject } {
  const version: Version = {
    delta: { 'src/stock.ts': { data: Buffer.from(text).toString('base64') } },
    patch: `+${text}\n`,
  };
  const candidate = { id, digest: digest(version), paths: ['src/stock.ts'], added: 1, deleted: 0, summary: '' };
  return { candidate, object: evidence(`version/${id}`, version) };
}

function verify(
  { id, digest: version }: Candidate,
  revision: number,
  result: Check,
): { run: Verification; object: StoredObject } {
  const record: CheckRecord = { digest: version, checks: [result] };
  const run: Verification = {
    id: `verify-${revision}`,
    record_digest: digest(record),
    image: 'worker',
    revision,
    candidate_id: id,
    digest: version,
    count: 1,
  };
  if (result.exit !== 0) {
    run.failed = 1;
    run.diagnostic = failureFingerprint(result);
  }
  return { run, object: evidence(`checks/${run.id}`, record) };
}

function observe(task: Task, signals: Signal[]): Reports {
  const reports = observerLenses().map((lens) =>
    bindObservation({ summary: '確認しました', signals: lens === 'scope' ? signals : [] }, lens, target(task)),
  );
  return Object.fromEntries(reports.map((report) => [report.lens, report]));
}

/** A failed and an accepted version, with an amendment in between and a later note on the failure. */
async function finished() {
  const store = memoryStore();
  const tasks = openTasks(store);
  let stored = await tasks.create(request, newTask(), { event });
  while (stored.task.revision < 9) stored = await tasks.save(stored, structuredClone(stored.task), { event });

  const next = structuredClone(stored.task);
  next.state = 'ready';
  next.stage = 'decide';
  next.answers = { 'respond-1': { question: '単位は要りますか', answer: 'はい', revision: 2 } };

  const first = change('implement-1', '残数');
  const failed = verify(first.candidate, 3, check(failure, 1));
  next.candidate = first.candidate;
  const rejected: DecisionRecord = {
    id: 'decide-1',
    candidate_id: first.candidate.id,
    digest: first.candidate.digest,
    inputs: 'inputs',
    reports: observe(next, [signal]),
    judgment: {
      verdict: 'unsure',
      action: '表示の文言を確認してください',
      responses: [{ ref: 'scope-1', use: 'dismiss', reason: '追加の連携は依頼外です' }],
    },
  };

  const schedule = {
    id: 'replan-1',
    revision: 5,
    trigger: '型の変更が必要',
    schedule: { reason: '先に型を直す', groups: [['型'], ['一覧', '詳細']] },
  };
  const amendment = { revision: 6, number: 1, before, after };
  next.schedules = [schedule];
  next.amendments = [amendment];

  const second = change('implement-2', '欠品');
  const passing = check('2 件成功');
  const passed = verify(second.candidate, 8, passing);
  passed.run.conditions_revision = 6;
  next.candidate = second.candidate;
  next.checks = [passing];
  next.checked = second.candidate.digest;
  next.check_seal = digest(next.checks);
  next.verifications = [failed.run, passed.run];
  next.reports = observe(next, []);
  const accepted: DecisionRecord = {
    id: 'decide-2',
    conditions_revision: 6,
    candidate_id: second.candidate.id,
    digest: second.candidate.digest,
    ...judgmentBasis(next, [rejected]),
    judgment: { verdict: 'pass', action: '訂正後の条件を満たします', responses: [] },
  };
  next.decisions = [rejected, accepted];

  const note = { revision: 10, ref: 'check-3-1', mode: 'withdraw', reason: '環境の障害でした' } as const;
  next.feedback = [note];
  const objects = [
    first.object,
    failed.object,
    second.object,
    passed.object,
    evidence('decision/decide-1', rejected),
    evidence('decision/decide-2', accepted),
    evidence('schedule/replan-1', schedule),
    evidence('amendment/6', amendment),
    evidence('feedback/10', note),
  ];
  stored = await tasks.save(stored, next, { event, objects });
  return { store, tasks, stored, task: stored.task };
}

test('a search covers the whole original text and shows the part that matches', async () => {
  const { tasks } = await finished();
  const all = await recall({ tasks }, 'task', {});
  assert.deepEqual(
    all.entries.map(({ ref }) => ref),
    [
      'request',
      'amend-6',
      'answer-respond-1',
      'schedule-5',
      'decision-2',
      'decision-1',
      'check-8-1',
      'check-3-1',
    ],
  );
  assert.equal(all.revision, 10);
  assert.equal(all.unavailable, undefined);
  assert.equal(all.next, undefined);

  const { entries: found } = await recall({ tasks }, 'task', { query: ' itemvalue ' });
  assert.equal(found.length, 1);
  const [entry] = found;
  assert.equal(entry.ref, 'check-3-1');
  assert.match(entry.text, /^…検+非表示の行で ItemValue が不足$/);
  assert.equal(entry.excerpt, true);
  // A list names the last note, but its reason and the criteria take a lookup.
  assert.deepEqual(entry.notes, [{ revision: 10, ref: 'check-3-1', mode: 'withdraw', reason: '' }]);
  assert.equal(entry.criteria, undefined);
  assert.equal(entry.command, undefined);

  const byNote = await recall({ tasks }, 'task', { query: '環境の障害' });
  assert.deepEqual(
    byNote.entries.map(({ ref, text }) => [ref, text]),
    [['check-3-1', '環境の障害でした']],
  );
});

test('a reference gives the complete record with the criteria of its time', async () => {
  const { tasks, task } = await finished();
  const read = (ref: string) => original({ tasks }, task, ref);

  const failed = await read('check-3-1');
  assert.equal(failed.text, failure);
  assert.equal(failed.exit, 1);
  assert.equal(failed.past, true);
  assert.equal(failed.diagnostic, failureFingerprint(check(failure, 1)));
  assert.deepEqual(failed.criteria, [before]);
  assert.deepEqual(failed.command, ['npm', 'test']);
  assert.deepEqual(failed.notes, task.feedback);
  assert.deepEqual(failed.actions, ['clear']);

  const passed = await read('check-8-1');
  assert.equal(passed.exit, 0);
  assert.equal(passed.past, false);
  assert.deepEqual(passed.criteria, [after]);

  const earlier = await read('decision-1');
  assert.equal(earlier.past, true);
  assert.deepEqual(earlier.criteria, [before]);
  assert.ok(earlier.text.startsWith('表示の文言を確認してください\n\n'));
  assert.ok(earlier.text.includes('src/stock.ts 12 行\n別サービスにも対応する案\n連携先が増える\ndismiss'));
  assert.ok(earlier.text.includes('追加の連携は依頼外です'));

  const current = await read('decision-2');
  assert.equal(current.past, false);
  assert.deepEqual(current.criteria, [after]);
  assert.deepEqual(current.actions, ['reject']);

  assert.equal((await read('amend-6')).text, `${before}\n↓\n${after}`);
  assert.equal((await read('schedule-5')).text, '型の変更が必要\n先に型を直す\n型\n一覧 / 詳細');
  const answered = await read('answer-respond-1');
  assert.equal(answered.text, '単位は要りますか\nはい');
  // The record does not know who answered.
  assert.equal(answered.title, '回答・補足');
  assert.deepEqual((await read('request')).criteria, [before]);
});

test('a record opens the version that it was about', async () => {
  const { tasks, store } = await finished();
  for (const ref of ['check-3-1', 'decision-1']) {
    assert.equal((await recall({ tasks }, 'task', { ref, diff: true })).diff, '+残数\n');
  }
  assert.equal((await recall({ tasks }, 'task', { ref: 'decision-2', diff: true })).diff, '+欠品\n');
  await assert.rejects(recall({ tasks }, 'task', { ref: 'request', diff: true }), { code: 'action' });

  store.contents.delete('task/version/implement-1');
  await assert.rejects(recall({ tasks }, 'task', { ref: 'check-3-1', diff: true }), { code: 'snapshot' });
});

test('only a record that does not exist is reported as missing', async () => {
  const { tasks } = await finished();
  const unknown = ['decision-3', 'check-3', 'check-3-2', 'check-31-1', 'answer-respond', 'brief', '../../pin'];
  for (const ref of unknown) {
    await assert.rejects(recall({ tasks }, 'task', { ref }), { code: 'not_found' }, ref);
  }
  await assert.rejects(recall({ tasks }, 'another', {}), { code: 'not_found' });

  const ambiguous: Lookup[] = [
    { ref: 'request', query: '在庫' },
    { ref: 'request', offset: 1 },
    { diff: true },
    { offset: -1 },
  ];
  for (const lookup of ambiguous) {
    await assert.rejects(recall({ tasks }, 'task', lookup), { code: 'invalid' });
  }
});

test('a record without its original is named and never shown', async () => {
  const { tasks, store } = await finished();
  const cases = [
    { name: 'checks/verify-3', listed: 'check-3', refs: ['check-3', 'check-3-1'] },
    { name: 'decision/decide-1', listed: 'decision-1', refs: ['decision-1'] },
    { name: 'amendment/6', listed: 'amend-6', refs: ['amend-6'] },
    { name: 'schedule/replan-1', listed: 'schedule-5', refs: ['schedule-5'] },
    { name: 'feedback/10', listed: 'check-3-1', refs: ['check-3-1'] },
  ];
  for (const { name, listed, refs } of cases) {
    const key = `task/${name}`;
    const data = store.contents.get(key);
    assert.ok(data);
    for (const damage of [() => store.contents.delete(key), () => store.contents.set(key, Buffer.from('{}'))]) {
      damage();
      const all = await recall({ tasks }, 'task', {});
      assert.deepEqual(all.unavailable, [listed], name);
      assert.equal(all.entries.length, 7, name);
      assert.ok(!all.entries.some(({ ref }) => refs.includes(ref)), name);

      // Nobody knows whether it would have matched.
      const none = await recall({ tasks }, 'task', { query: 'どこにもない語' });
      assert.deepEqual([none.entries, none.unavailable], [[], [listed]], name);
      for (const ref of refs) {
        await assert.rejects(recall({ tasks }, 'task', { ref }), { code: 'snapshot' }, ref);
      }
    }
    store.contents.set(key, data);
  }
  assert.equal((await recall({ tasks }, 'task', {})).unavailable, undefined);
});

test('a summary that says something else than its original is not trusted', async () => {
  const { tasks, task } = await finished();
  const changes: ((run: Verification) => void)[] = [
    (run) => delete run.record_digest,
    (run) => delete run.failed,
    (run) => (run.diagnostic = 'another'),
    (run) => (run.digest = 'another'),
    (run) => (run.count = 2),
  ];
  for (const alter of changes) {
    const altered = structuredClone(task);
    assert.ok(altered.verifications);
    const [run] = altered.verifications;
    alter(run);
    await assert.rejects(recordedChecks({ tasks }, altered, run), { code: 'snapshot' });
    await assert.rejects(original({ tasks }, altered, 'check-3-1'), { code: 'snapshot' });
    assert.deepEqual((await entries({ tasks }, altered, {})).unavailable, ['check-3']);
  }

  // The current criteria must not stand in for those that nobody can tell.
  const altered = structuredClone(task);
  assert.ok(altered.verifications);
  altered.verifications[0].conditions_revision = 5;
  await assert.rejects(original({ tasks }, altered, 'check-3-1'), { code: 'snapshot' });
});

test('a reference reads only its own originals, and a search reads each of them once', async () => {
  const { store } = await finished();
  const reads: string[] = [];
  const tasks = openTasks({
    ...store,
    object(id, name) {
      reads.push(name);
      return store.object(id, name);
    },
  });
  const cases: [ref: string, names: string[]][] = [
    ['request', []],
    ['answer-respond-1', []],
    ['decision-1', ['decision/decide-1']],
    ['check-3-1', ['checks/verify-3', 'feedback/10']],
  ];
  for (const [ref, names] of cases) {
    await recall({ tasks }, 'task', { ref });
    assert.deepEqual(reads.splice(0), names, ref);
  }

  await recall({ tasks }, 'task', { query: 'どこにもない語' });
  assert.deepEqual(reads.toSorted(), [
    'amendment/6',
    'checks/verify-3',
    'checks/verify-8',
    'decision/decide-1',
    'decision/decide-2',
    'feedback/10',
    'schedule/replan-1',
  ]);
});

test('an unreachable store is not mistaken for damaged records', async () => {
  const { store } = await finished();
  const tasks = openTasks({
    ...store,
    object: async () => {
      throw new StoreError('database');
    },
  });
  await assert.rejects(recall({ tasks }, 'task', {}), { code: 'database' });
  await assert.rejects(recall({ tasks }, 'task', { ref: 'decision-1' }), { code: 'database' });
});

test('a running task already shows its latest result', async () => {
  const { tasks, stored } = await finished();
  const next = structuredClone(stored.task);
  assert.ok(next.candidate && next.verifications);
  const { run, object } = verify(next.candidate, 11, check('追加の検証'));
  run.conditions_revision = 6;
  next.state = 'running';
  next.verifications.push(run);
  await tasks.save(stored, next, { event, objects: [object] });

  const journal = await recall({ tasks }, 'task', { query: '検証' });
  assert.equal(journal.revision, 11);
  assert.deepEqual(
    journal.entries.filter(({ kind }) => kind === 'check').map(({ ref, past }) => [ref, past]),
    [
      ['check-11-1', false],
      ['check-8-1', true],
      ['check-3-1', true],
    ],
  );
  const { entries: opened } = await recall({ tasks }, 'task', { ref: 'check-3-1' });
  assert.deepEqual(opened[0].actions, []);
});

test('every match is on exactly one page, and every page names the unavailable records', async () => {
  const tasks = openTasks(memoryStore());
  // The lower case of this letter is longer than the letter.
  const text = `${'İ'.repeat(82)}確認しました。\n`;
  const answers = Object.fromEntries(
    Array.from({ length: 31 }, (_, i): [string, Answer] => [
      `step-${i}`,
      { question: '', answer: text, revision: i + 1 },
    ]),
  );
  const lost = { id: 'replan', revision: 1, trigger: '', schedule: { reason: '', groups: [] } };
  const { task } = await tasks.create(request, newTask({ answers, schedules: [lost] }), { event });

  const query = '確認しました';
  const first = await entries({ tasks }, task, { query });
  assert.equal(first.next, 30);
  assert.equal(first.entries.length, 30);
  assert.equal(first.entries[0].ref, 'answer-step-30');
  assert.ok(first.entries.every((entry) => entry.text.startsWith('…') && entry.text.includes(query)));

  const second = await entries({ tasks }, task, { query, offset: first.next });
  assert.equal(second.next, undefined);
  assert.deepEqual(
    second.entries.map(({ ref }) => ref),
    ['answer-step-0'],
  );
  assert.deepEqual([first.unavailable, second.unavailable], [['schedule-1'], ['schedule-1']]);
  assert.equal((await original({ tasks }, task, 'answer-step-0')).text, text);
});

test('an interrupted search gives no partial result', async () => {
  const { tasks } = await finished();
  const signal = AbortSignal.abort();
  await assert.rejects(recall({ tasks }, 'task', {}, signal), { name: 'AbortError' });
  await assert.rejects(recall({ tasks }, 'task', { ref: 'request' }, signal), { name: 'AbortError' });
});
