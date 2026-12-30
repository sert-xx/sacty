import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Request, Result } from '@sacty/contracts/job';
import type { Signal } from '@sacty/contracts/policy';
import type { RunResult } from '@sacty/system/process';

import { classify, decodeAgent } from '../src/decode.js';
import { decision, digest, sample } from './prompt/requests.js';

const done = { summary: '保存しました。', dependency: '', question: '' };
const unused = { input_tokens: 0, output_tokens: 0 };

async function temporary(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'sacty-decode-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function output(events: unknown[], code = 0): RunResult {
  const lines = events.map((event) => (typeof event === 'string' ? event : JSON.stringify(event)));
  return { stdout: Buffer.from(lines.join('\n')), stderr: Buffer.alloc(0), code };
}

function envelope(answer: unknown, extra: object = {}): object {
  return { type: 'result', subtype: 'success', is_error: false, structured_output: answer, ...extra };
}

/** Decodes an answer that Claude Code reports as a success. */
function decode(request: Request, answer: unknown, extra: object = {}): Promise<Result> {
  return decodeAgent(request, output([envelope(answer, extra)]), '');
}

/** Decodes the text that Codex left in its answer file. */
async function decodeFile(t: TestContext, answer: string | Uint8Array, request: Request): Promise<Result> {
  const last = join(await temporary(t), 'answer.json');
  await writeFile(last, answer);
  const tokens = { input_tokens: 12, output_tokens: 5 };
  return decodeAgent(request, output([{ type: 'turn.completed', usage: tokens }]), last);
}

function rejected(result: Result, code: string, message = /./): void {
  assert.equal(result.problem?.code, code);
  assert.match(result.problem?.message ?? '', message);
  assert.deepEqual(Object.keys(result).sort(), ['problem', 'usage']);
}

test('both CLIs return the same outcome with their own usage', async (t) => {
  const usage = { input_tokens: 8, output_tokens: 3, cache_read_input_tokens: 90 };
  assert.deepEqual(await decode(sample('implement'), done, { usage, total_cost_usd: 0.03 }), {
    summary: '保存しました。',
    usage: { input_tokens: 8, output_tokens: 3, reported_usd: 0.03 },
  });
  assert.deepEqual(await decodeFile(t, JSON.stringify(done), sample('implement', {}, 'codex')), {
    summary: '保存しました。',
    usage: { input_tokens: 12, output_tokens: 5 },
  });
});

test('Claude Code can also answer in the text of its envelope', async () => {
  for (const structured of [null, undefined]) {
    const result = await decode(sample('implement'), structured, { result: JSON.stringify(done) });
    assert.equal(result.summary, '保存しました。');
  }
  rejected(await decode(sample('implement'), null, { result: '完了しました。' }), 'invalid_output');
  rejected(await decode(sample('implement'), null), 'invalid_output');
});

test('a failure in the envelope is never a result', async () => {
  const cases: [object, string][] = [
    [{ is_error: true, result: 'Failed to authenticate: expired' }, 'auth'],
    [{ is_error: true, result: 'API Error: rate limit' }, 'limit'],
    [{ subtype: 'error_max_turns', is_error: undefined }, 'turn_limit'],
    [{ subtype: 'error_during_execution', errors: ['Too many requests'] }, 'limit'],
    [{ subtype: undefined }, 'cli'],
    [{ is_error: 'false' }, 'cli'],
    [{ type: 'assistant' }, 'invalid_output'],
  ];
  for (const [extra, code] of cases) rejected(await decode(sample('implement'), done, extra), code);
  for (const text of ['', 'done', '[]', '{"type":"result"']) {
    rejected(await decodeAgent(sample('implement'), output([text]), ''), 'invalid_output');
  }
});

test('a failed or incomplete command has no result but keeps its usage', async (t) => {
  const usage = { input_tokens: 8, output_tokens: 3 };
  const valid = output([envelope(done, { usage })]);
  const cases: [Partial<RunResult>, string][] = [
    [{ code: 1 }, 'cli'],
    [{ code: 255 }, 'cli'],
    [{ code: 137 }, 'process'],
    [{ truncated: true }, 'output_limit'],
  ];
  for (const [change, code] of cases) {
    const result = await decodeAgent(sample('implement'), { ...valid, ...change }, '');
    rejected(result, code);
    assert.deepEqual(result.usage, usage);
  }

  const last = join(await temporary(t), 'answer.json');
  await writeFile(last, JSON.stringify(done));
  const codex = sample('implement', {}, 'codex');
  const completed = { type: 'turn.completed', usage };
  rejected(await decodeAgent(codex, output([completed], 1), last), 'cli');
  rejected(await decodeAgent(codex, output([{ type: 'turn.failed' }, completed]), last), 'cli');
  rejected(await decodeAgent(codex, output([{ type: 'turn.started' }]), last), 'invalid_output', /ターン完了/);
});

test('the work of the model does not decide why a CLI failed', () => {
  const work = '401 unauthorized, rate limit, error_max_turns';
  const events = [
    { type: 'item.completed', item: { type: 'agent_message', text: work } },
    { type: 'item.completed', item: { type: 'command_execution', aggregated_output: work } },
    { type: 'turn.failed', error: { message: 'stream disconnected' } },
  ];
  assert.equal(classify(output(events, 1)).problem?.code, 'cli');
  assert.equal(classify(output([envelope(null, { result: work })], 1)).problem?.code, 'cli');
  const cut = { ...output([`{"type":"item.completed","text":"${work}`]), truncated: true };
  assert.equal(classify(cut).problem?.code, 'output_limit');
});

test('the messages of the CLI explain a failure without being repeated', () => {
  const marker = 'synthetic-marker';
  const cases: [RunResult, string][] = [
    [{ ...output([], 1), stderr: Buffer.from(`Not logged in ${marker}`) }, 'auth'],
    [output([`Invalid API key ${marker}`], 1), 'auth'],
    [output([{ type: 'error', message: `usage limit ${marker}` }], 1), 'limit'],
    [output([{ type: 'turn.failed', error: { message: `401 Unauthorized ${marker}` } }], 1), 'auth'],
    [output([`unknown ${marker}`], 2), 'cli'],
  ];
  for (const [out, code] of cases) {
    const result = classify(out);
    rejected(result, code);
    assert.ok(!JSON.stringify(result).includes(marker));
  }
});

test('a recovered connection does not discard a completed Codex turn', async (t) => {
  const last = join(await temporary(t), 'answer.json');
  await writeFile(last, JSON.stringify(done));
  const events = ['warning', { type: 'error', message: 'Reconnecting... 1/5' }, { type: 'turn.completed' }];
  const result = await decodeAgent(sample('implement', {}, 'codex'), output(events), last);
  assert.deepEqual(result, { summary: '保存しました。', usage: unused });
});

test('Codex must leave one unambiguous answer in a regular file', async (t) => {
  const request = sample('implement', {}, 'codex');
  const text = JSON.stringify(done);
  const invalid: (string | Uint8Array)[] = [
    '',
    'null',
    `${text}${text}`,
    '{"summary":"a","summary":"b"}',
    '{"summary":"a","approved":true}',
    '{"summary":1}',
    '{"summary":""}',
    Buffer.concat([Buffer.from('{"summary":"'), Buffer.from([0xff]), Buffer.from('"}')]),
    JSON.stringify({ ...done, summary: 'a'.repeat(64 * 1024) }),
  ];
  for (const answer of invalid) {
    const result = await decodeFile(t, answer, request);
    rejected(result, 'invalid_output');
    assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 5 });
  }

  const directory = await temporary(t);
  await writeFile(join(directory, 'other.json'), text);
  await symlink('other.json', join(directory, 'link.json'));
  for (const name of ['missing.json', 'link.json']) {
    const out = output([{ type: 'turn.completed' }]);
    rejected(await decodeAgent(request, out, join(directory, name)), 'invalid_output');
  }
});

test('counters that cannot be right are not recorded', async () => {
  const invalid: object[] = [
    { usage: { input_tokens: -1, output_tokens: 3 } },
    { usage: { input_tokens: 1.5, output_tokens: 3 } },
    { usage: { input_tokens: '8', output_tokens: 3 } },
    { usage: { input_tokens: 8, output_tokens: 3 }, total_cost_usd: -1 },
    { usage: null },
  ];
  for (const extra of invalid) {
    assert.deepEqual(await decode(sample('implement'), done, extra), {
      summary: '保存しました。',
      usage: unused,
    });
  }
});

test('only the first author can ask or report a dependency', async () => {
  const question = { summary: '', dependency: '', question: '何回にしますか？' };
  const dependency = { summary: '未着手', dependency: '型の変更が先に必要です。', question: '' };
  const open = sample('implement', { can_report_dependency: true });
  assert.deepEqual(await decode(open, question), { question: '何回にしますか？', usage: unused });
  assert.equal((await decode(open, dependency)).dependency, '型の変更が先に必要です。');
  rejected(await decode(sample('implement'), question), 'invalid_output');
  rejected(await decode(sample('implement'), dependency), 'invalid_output');
  const part = sample('implement', { can_report_dependency: true, part: 1 });
  rejected(await decode(part, question), 'invalid_output');
  rejected(await decode(open, { ...question, dependency: '型の変更' }), 'invalid_output');
});

test('a plan keeps the stated criteria and only splits work on request', async () => {
  const brief = {
    goal: '複数の明細を登録する',
    criteria: ['登録した順に入る'],
    approach: ['保存処理を直す', '画面を直す'],
    excludes: [],
    question: '',
    parallel: true,
  };
  rejected(await decode(sample('plan'), brief), 'invalid_output', /要件と設計/);
  const request = sample('plan', { can_split: true });
  assert.deepEqual((await decode(request, brief)).brief, brief);
  rejected(await decode(request, { ...brief, criteria: ['別の条件'] }), 'invalid_output');
});

test('a new order of work needs a reason', async () => {
  const schedule = { reason: '保存処理を先に直します。', groups: [['保存処理を直す']] };
  assert.deepEqual((await decode(sample('replan'), schedule)).schedule, schedule);
  rejected(await decode(sample('replan'), { ...schedule, reason: '' }), 'invalid_output', /実施順/);
});

test('an environment must be one of the options', async () => {
  const request = sample('choose', { options: [{ name: 'node', context: 'node' }] });
  const choice = { name: 'node', reason: 'Node.js のプロジェクトです。' };
  assert.deepEqual((await decode(request, choice)).choice, choice);
  for (const invalid of [
    { ...choice, name: 'other' },
    { ...choice, reason: '' },
    { ...choice, image: 'x' },
  ]) {
    rejected(await decode(request, invalid), 'invalid_output', /作業環境を一つ/);
  }
});

test('a review and an observation cannot omit their evidence', async () => {
  const opinion = { verdict: 'pass', summary: '条件を確認しました。', findings: [] };
  const review = sample('review', { lens: 'scope' });
  assert.deepEqual((await decode(review, opinion)).opinion, opinion);
  const usage = { input_tokens: 8, output_tokens: 3 };
  const unfounded = await decode(review, { ...opinion, verdict: 'change' }, { usage });
  rejected(unfounded, 'invalid_output', /この観点の結論/);
  assert.deepEqual(unfounded.usage, usage);

  const observation = { summary: '差分を確認しました。', signals: [] };
  const observe = sample('observe', { lens: 'scope' });
  assert.deepEqual((await decode(observe, observation)).observation, observation);
  for (const invalid of [opinion, { ...observation, summary: '' }, { ...observation, probe_input: '{}' }]) {
    rejected(await decode(observe, invalid), 'invalid_output', /この観点だけ/);
  }
});

test('a counterexample only proposes one operation', async () => {
  const request = sample('observe', { lens: 'counterexample' });
  const reply = (input: unknown): Promise<Result> =>
    decode(request, { summary: '2件目の例外', probe_input: input });
  assert.deepEqual((await reply('{"b":1, "a":2}')).observation, {
    summary: '2件目の例外',
    signals: [],
    probe_input: '{"a":2,"b":1}',
  });
  assert.deepEqual((await reply('')).observation, { summary: '2件目の例外', signals: [] });
  for (const input of [undefined, null, 'rm', '[]', '{"a":1,"a":2}']) {
    rejected(await reply(input), 'invalid_output', /実測したい操作/);
  }
});

test('a decision answers the current reports and gives a basis for each repair', async () => {
  const pass = { verdict: 'pass', action: '条件と検証を照合しました。', responses: [], corrections: [] };
  assert.deepEqual((await decode(decision(), pass)).judgment, pass);
  rejected(await decode(decision(), { ...pass, verdict: 'change' }), 'invalid_output', /corrections が必要/);
  const stray = { ref: 'scope-1', use: 'dismiss', reason: '範囲内です。' };
  rejected(await decode(decision(), { ...pass, responses: [stray] }), 'invalid_output', /指摘はありません/);
  rejected(await decode(decision({ candidate_digest: 'c'.repeat(64) }), pass), 'invalid_output', /同じ版/);
});

test('a rejected quote is explained without being repeated', async () => {
  const signal: Signal = { file: '', line: 0, fact: '0件が残る', impact: '要件に照らす', uncertainty: '' };
  const request = decision({ repair_bases: ['current', 'original'], repeated_sample: true });
  request.input.reports = {
    ...request.input.reports,
    comparison: { lens: 'comparison', digest, summary: '失敗時の記録', signals: { 'comparison-1': signal } },
  };
  const retract = (reconsider: string): Promise<Result> =>
    decode(request, {
      verdict: 'pass',
      action: '合成機密の説明',
      responses: [{ ref: 'comparison-1', use: 'dismiss', reason: '合成機密の理由' }],
      corrections: [],
      repair_from: 'current',
      reconsider,
      watch: [],
    });
  assert.equal((await retract('登録した順に入る')).judgment?.reconsider, '登録した順に入る');
  for (const [quote, reason] of [
    ['', /reconsider が空/],
    ['合成機密の一文', /そのままの形で見つかりません/],
    ['合成機密\n二行目', /240文字以内の原文/],
  ] as const) {
    const result = await retract(quote);
    rejected(result, 'invalid_output', reason);
    assert.ok(!JSON.stringify(result).includes('合成機密'));
  }
});

test('an open consultation leaves out the fields that it did not use', async () => {
  const request = sample('respond', { mode: 'ask' });
  const citation = { criterion: 0, source: 'src/save.mjs', line: 9, quote: 'save(db, items)', fact: '入口' };
  const reply = {
    reason: '現状を確認しました。',
    evidence: [citation],
    assumptions: [],
    unknowns: [],
    use_inspection: '',
    inspect: false,
    answer: '登録は未実装です。',
    page: null,
    epic: null,
    proposal: null,
  };
  assert.deepEqual((await decode(request, reply)).response, {
    reason: '現状を確認しました。',
    // The line is corrected from the source.
    evidence: [{ ...citation, line: 1 }],
    assumptions: [],
    unknowns: [],
    answer: '登録は未実装です。',
  });
  const invented = { ...reply, evidence: [{ ...citation, quote: '存在しない行' }] };
  rejected(await decode(request, invented), 'invalid_output', /引用が原文にありません/);
  rejected(await decode(request, { ...reply, approved: true }), 'invalid_output', /項目と形式/);
});

test('an explicit kind of work needs no field for the other results', async () => {
  const page = { title: '登録の手順', intro: '明細を順に登録します。', sections: [] };
  const reply = { reason: '手順の案内です。', evidence: [], assumptions: [], unknowns: ['画面は未確認'], page };
  const { response } = await decode(sample('respond', { mode: 'page' }), reply);
  assert.deepEqual(response, { ...reply, answer: '' });
  rejected(await decode(sample('respond', { mode: 'research' }), reply), 'invalid_output', /種類が一致/);
});

test('a verification has no answer to decode', async () => {
  rejected(await decode(sample('verify'), done), 'invalid_output');
  const request: Request = { ...sample('verify'), agent: { provider: '' } };
  rejected(await decode(request, done), 'invalid_output');
});
