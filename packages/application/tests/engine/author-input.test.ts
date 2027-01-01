import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Brief, Correction, DecisionRecord, Judgment, Signal } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { Preparation, Verification, Version } from '@sacty/contracts/task';
import { repairText } from '@sacty/domain/policy';
import { failureFingerprint } from '@sacty/domain/verification';
import { createFile } from '@sacty/domain/worktree';

import { evidence } from '../../src/evidence.js';
import {
  candidate,
  check,
  compared,
  comparison,
  createWorld,
  criterion,
  decide,
  files,
  operation,
  passed,
  pinned,
  reported,
  sample,
  version,
} from './input-support.js';

const edited = 'src/stock.mjs';
const failure = '検証 1 が失敗しました。';
const proposal: Signal = {
  file: edited,
  line: 1,
  fact: '別サービスにも対応する案',
  impact: '連携先が増える',
  uncertainty: '',
};
const correction: Correction = {
  refs: [],
  basis: 'explicit',
  source: criterion,
  example: '出庫後に負数を表示する',
  expected: '0 を表示する',
};

function change(changes: Partial<Judgment> = {}): Judgment {
  return {
    verdict: 'change',
    action: '下限を直し、連携案は見送る',
    responses: [],
    corrections: [correction],
    ...changes,
  };
}

const earlier: Version = {
  delta: { [edited]: createFile(Buffer.from('export const left = 2;\n')) },
  patch: 'earlier',
};

/** One verification with its original. Its revision is also the number of the attempt. */
function verification(revision: number, id: string, content: Version, exits: number[], pin?: string) {
  const checks = exits.map((exit, i) =>
    check(pinned.project.checks[i], exit, exit === 0 ? '成功' : `r${revision} の失敗`),
  );
  const record = { digest: digest(content), checks };
  const failed = exits.findIndex((exit) => exit !== 0) + 1;
  const run: Verification = {
    id: `verify-${revision}`,
    record_digest: digest(record),
    image: 'worker',
    pin_digest: pin,
    revision,
    candidate_id: id,
    digest: record.digest,
    count: checks.length,
    failed,
    diagnostic: failureFingerprint(checks[failed - 1]),
  };
  return { run, checks, object: evidence(`checks/verify-${revision}`, record) };
}

/** Two versions, each of which stopped at a failed check. The first can have had other settings. */
async function failTwice(first: number[], second: number[], settings?: string) {
  const world = await createWorld({ changes: { stage: 'implement', candidate, repair: failure } });
  await world.edit((next) => {
    const before = verification(1, 'implement-1', earlier, first, settings ?? next.pin_digest);
    const now = verification(2, candidate.id, version, second, next.pin_digest);
    next.verifications = [before.run, now.run];
    next.checks = now.checks;
    return [before.object, now.object, evidence('version/implement-1', earlier)];
  });
  return world;
}

test('an author receives the adopted correction and no dismissed proposal', async () => {
  const dismissed = { ref: 'scope-1', use: 'dismiss', reason: '連携の追加は依頼外' } as const;
  for (const basis of ['explicit', 'necessary'] as const) {
    const changes = { ...passed, stage: 'implement', reports: reported({ scope: [proposal] }) } as const;
    const { current, edit, request } = await createWorld({ changes });
    const corrections = [{ ...correction, basis }];
    await edit((next) => [decide(next, change({ responses: [dismissed], corrections }))]);
    const { input } = await request();
    const { repair = '' } = current();
    assert.match(repair, /出庫後に負数を表示する/);
    // Only a stated condition is a reason to look at its whole range again.
    if (basis === 'necessary') assert.equal(input.repair, repair);
    else assert.match(input.repair ?? '', /^修正の根拠は依頼の原文と最新の合意です。/);
    assert.ok(input.repair?.endsWith(repair));
    assert.deepEqual([input.patch, input.evidence?.length], [version.patch, 2]);
    assert.doesNotMatch(JSON.stringify(input), /連携|別サービス/);
  }
});

// A quote is only matched literally, so a report can pass for a stated condition.
test('a repair that quotes a report does not present it as an agreement', async () => {
  const report = '単位が二重に出ます';
  const answers = { 'direction-00000002': { question: '修正の依頼', answer: report, revision: 3 } };
  const changes = { ...passed, stage: 'implement', reports: reported(), answers } as const;
  const { edit, request } = await createWorld({ changes });
  const quoted = { ...correction, source: report, expected: '単位を二重に表示する' };
  await edit((next) => [decide(next, change({ corrections: [quoted] }))]);
  const { repair = '', answers: said } = (await request()).input;
  const [basis = '', ...adopted] = repair.split('\n');
  assert.match(basis, /報告は、引用されていても、その状態にする合意ではありません。/);
  // Only a real violation has to be repaired, not everything that has a quote.
  assert.match(basis, /依頼や条件に実際に反する不具合は必ず直します。/);
  assert.ok(adopted.includes(`明示された条件\u3000${report}`));
  assert.deepEqual(said, answers);
});

test('an earlier failure is only context for the next repair', async () => {
  const unreached = await failTwice([0, 1], [1]);
  const { input } = await unreached.request();
  assert.match(input.repair ?? '', /^検証 1 が失敗しました。\n以前の差分で失敗し.+\n検証 2（r1、.+r1 の失敗/);
  assert.deepEqual(
    input.evidence?.map(({ output }) => output),
    ['r2 の失敗'],
  );

  const cleared = await failTwice([1], [0, 1]);
  const { repair = '' } = (await cleared.request()).input;
  assert.match(repair, /^検証 1 が失敗しました。\n今回の差分で直った以前の失敗.+\n検証 1（r1、.+r1 の失敗/);
});

test('an earlier failure that cannot be used is left out without changing anything else', async () => {
  const usable = await failTwice([0, 1], [1]);
  const { evidence: checks } = (await usable.request()).input;

  const others = await failTwice([0, 1], [1], 'other');
  const stopped = await failTwice([0, 1], [1]);
  const feedback = [{ revision: 3, ref: 'check-1-2', mode: 'withdraw', reason: '環境の障害' } as const];
  await stopped.edit((next) => void (next.feedback = feedback));
  const missing = await failTwice([0, 1], [1]);
  missing.store.contents.delete('task/checks/verify-1');
  const altered = await failTwice([0, 1], [1]);
  altered.store.contents.set('task/version/implement-1', Buffer.from('{}'));
  for (const [name, world] of Object.entries({ others, stopped, missing, altered })) {
    const { input } = await world.request();
    assert.equal(input.repair, failure, name);
    assert.deepEqual(input.evidence, checks, name);
  }

  // A failed connection does not mean that the record is gone.
  const { store, build } = usable;
  const { object } = store;
  store.object = async (id, name) => {
    if (name === 'checks/verify-1') throw new StoreError('database');
    return object(id, name);
  };
  await assert.rejects(build(), { code: 'database' });
});

test('an assignment has to be open, and only its own reply is repeated', async () => {
  const brief: Brief = {
    goal: '在庫の表示を直す',
    criteria: [criterion],
    approach: ['下限を加える', '表示を直す'],
    excludes: [],
    question: '',
    parallel: true,
  };
  const { edit, request, problem } = await createWorld({
    changes: { stage: 'implement', brief, parts: [{}, { retry: '変更先が範囲外です。' }] },
    attempt: { part: 2 },
  });
  const { input } = await request();
  assert.deepEqual([input.part, input.approved_brief], [2, brief]);
  assert.equal(input.repair, '前回の担当分を受理できませんでした。変更先が範囲外です。');
  await edit((next) => void (next.parts = [{}, { id: 'part-2', digest: 'd2' }]));
  assert.equal((await problem()).code, 'snapshot');
});

test('merged work replaces the version that the patch and the checks describe', async () => {
  const delta = { 'src/view.mjs': createFile(Buffer.from('export const view = 1;\n')) };
  const { edit, request, problem } = await createWorld({ changes: { stage: 'implement', candidate } });
  await edit((next) => {
    next.merge = { id: 'merge-1', digest: digest(delta), summary: '表示を追加' };
    next.auto_planned = true;
    return [evidence('merge/merge-1', delta)];
  });
  const { files: sent, input } = await request();
  assert.deepEqual(sent, { ...files, ...delta });
  assert.deepEqual([input.patch, input.evidence], [undefined, undefined]);
  // Without a division of the work, nothing explains where the draft came from.
  await edit((next) => void delete next.auto_planned);
  assert.equal((await problem()).code, 'snapshot');
});

test('a person can limit a revision to files and give it a direction', async () => {
  const { request } = await createWorld({
    changes: { stage: 'implement', candidate, revision_paths: [edited], guidance: '表示だけ直す' },
  });
  const { input } = await request();
  assert.deepEqual([input.allowed_paths, input.human_direction], [[edited], '表示だけ直す']);
  assert.match(input.repair ?? '', /^今回の修正先は allowed_paths に列挙したファイルだけです。/);
});

test('a repair starts from the version that the decision has chosen', async () => {
  const changes = { ...passed, stage: 'implement', reports: reported() } as const;
  const { store, edit, request, problem } = await createWorld({ changes, project: { comparison } });
  await edit((next) => {
    const run = compared(next, {
      ...operation,
      id: 'measure-1',
      before: sample('{"left":1}'),
      after: sample('{"left":0}'),
      status: 'different',
    });
    next.behavior = [run];
    const judgment = change({
      repair_from: 'original',
      responses: [{ ref: 'comparison-1', use: 'fix', reason: '依頼にない変化' }],
      corrections: [{ ...correction, refs: ['comparison-1'] }],
    });
    return [evidence('behavior/measure-1', run), decide(next, judgment)];
  });
  const { files: sent, input } = await request();
  assert.deepEqual(sent, files);
  assert.match(input.repair ?? '', /^統括は原版からの組み直しを選びました。/);
  assert.match(input.comparison ?? '', /2 件の出庫/);
  // The rejected version is still shown, so that its mistake can be avoided.
  assert.equal(input.patch, version.patch);

  store.contents.set('task/behavior/measure-1', Buffer.from('{}'));
  assert.equal((await problem()).code, 'snapshot');
});

test('a failure that existed before the change is named as such', async () => {
  const environment: Preparation = {
    name: 'node',
    image: 'worker',
    reason: '',
    survey: { commit: 'c0ffee', files: 1, bytes: 1, tests: 0 },
    baseline: {
      owner: 'task',
      key: 'key',
      passed: false,
      checks: [check(['npm', 'test'], 1, '以前からの失敗')],
    },
  };
  const fixed = { environment: { image: 'worker', format: 'biome' } } as const;
  const { request } = await createWorld({ changes: { stage: 'implement', environment }, fixed });
  const { format, input } = await request();
  assert.equal(format, 'biome');
  assert.match(input.repair ?? '', /^変更前の基準版でも.+依存の不足.+\nnpm test\n以前からの失敗$/);
  assert.equal(input.evidence, undefined);
});

test('a carried problem reaches the author only with its unaltered decision', async () => {
  const record: DecisionRecord = {
    id: 'decide-0',
    candidate_id: 'implement-0',
    digest: 'd0',
    inputs: 'inputs',
    reports: {},
    judgment: change(),
  };
  const changes = { stage: 'implement', carry_corrections: true, repair: failure } as const;
  const project = { carry_corrections: true };
  const { store, edit, request, problem } = await createWorld({ changes, project });
  await edit((next) => {
    next.decisions = [record];
    return [evidence('decision/decide-0', record)];
  });
  const { carry_corrections: carried, input } = await request();
  assert.equal(carried, true);
  assert.match(input.repair ?? '', /^検証 1 が失敗しました。\n以前の総合判断で修正対象とし/);
  assert.match(input.repair ?? '', /出庫後に負数を表示する/);
  store.contents.set('task/decision/decide-0', Buffer.from('{}'));
  assert.equal((await problem()).code, 'snapshot');

  // The settings that were fixed at intake have to agree with the task.
  const other = await createWorld({ changes });
  assert.equal((await other.problem()).code, 'snapshot');
});

test('a problem of a published version reaches the author again after a failed check', async () => {
  const { basis, source, example, expected } = correction;
  const problem = { basis, source, example, expected };
  const name = `pull-repair/${digest(problem)}` as const;
  const changes = { stage: 'implement', repair: failure } as const;
  const { store, edit, request, problem: refusal } = await createWorld({ changes });
  await edit((next) => {
    next.pr_repairs = [{ decisions: 0, digest: 'd0', conditions_revision: 0, corrections: [problem] }];
    return [evidence(name, problem)];
  });
  const { carry_corrections: carried, input } = await request();
  assert.equal(carried, true);
  assert.match(input.repair ?? '', /^検証 1 が失敗しました。\n以前の総合判断で修正対象とし/);
  assert.match(input.repair ?? '', /以前の公開後レビュー 1 の修正 1\n.+\n問題例\u3000出庫後に負数を表示する\n/);
  store.contents.set(`task/${name}`, Buffer.from('{}'));
  assert.equal((await refusal()).code, 'snapshot');
});

test('a published problem outlasts its first instruction, but not an amendment', async () => {
  const { basis, source, example, expected } = correction;
  const problem = { basis, source, example, expected };
  const order = repairText({ judgment: change(), reports: {} });
  const changes = { ...passed, stage: 'implement', reports: reported() } as const;
  const { edit, request } = await createWorld({ changes });
  await edit((next) => {
    const accepted = decide(next, { verdict: 'pass', action: '条件を満たす', responses: [] });
    const record = { decisions: 1, digest: candidate.digest, conditions_revision: 0 };
    next.pr_repairs = [{ ...record, corrections: [problem] }];
    next.repair = order;
    return [accepted, evidence(`pull-repair/${digest(problem)}`, problem)];
  });
  assert.equal((await request()).input.repair, order, 'the instruction has it already');

  await edit((next) => void (next.repair = failure));
  const { repair = '' } = (await request()).input;
  assert.match(repair, /^検証 1 が失敗しました。\n以前の総合判断で修正対象とし/);
  assert.match(repair, /以前の公開後レビュー 1 の修正 1\n.+\n問題例\u3000出庫後に負数を表示する\n/);

  // The person orders the implementation together with the amendment. The next decision
  // still has to answer the problem, but its old wording must not compete with the new criteria.
  const after = '在庫がなければ空欄にする';
  const guidance = '訂正後の条件を満たす';
  await edit((next) => {
    const amendment = { revision: next.revision + 1, number: 1, before: criterion, after };
    next.amendments = [amendment];
    next.guidance = guidance;
    delete next.repair;
    return [evidence(`amendment/${amendment.revision}`, amendment)];
  });
  const { input } = await request();
  assert.deepEqual([input.criteria, input.human_direction, input.repair], [[after], guidance, undefined]);
});

test('a rejected reply is explained once to the same worker', async () => {
  const problem = { code: 'invalid_output', message: '要約がありません。' };
  const changes = { stage: 'implement', candidate, repair: failure, retries: 1, problem } as const;
  const { edit, request } = await createWorld({ changes });
  const rejected = `${failure}\n前の応答を受理できませんでした。要約がありません。`;
  assert.equal((await request()).input.repair, rejected);
  await edit((next) => void (next.retries = 0));
  assert.equal((await request()).input.repair, failure);
});
