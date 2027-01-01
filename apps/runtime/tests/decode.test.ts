import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Credential, Request, Result } from '@sacty/contracts/job';
import type { Signal } from '@sacty/contracts/policy';
import { validateResult } from '@sacty/domain/job';
import type { RunResult } from '@sacty/system/process';

import { classify, decodeAgent } from '../src/decode.js';
import { decision, digest, document, file, sample, secret } from './prompt/requests.js';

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
    [{ is_error: true, result: 'Try again later', api_error_type: 'rate_limit_error' }, 'limit'],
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

const keys = ['api-key', 'bedrock'] as const;

/** An implementation by Claude Code that also asks for the details of its usage. */
function connected(mode: Credential['mode']): Request {
  return { ...sample('implement'), credential: { mode, value: secret }, usage_details: true };
}

test('only a login of Claude Code can print anything beside its report', async () => {
  const usage = { input_tokens: 8, output_tokens: 3 };
  const report = envelope(done, { usage, total_cost_usd: 0.03 });
  const text = JSON.stringify(report);
  const missing = { ...unused, details: { status: 'unreported' } };
  const lines: Record<string, unknown[]> = {
    'text before it': ['warning', report],
    'text after it': [report, 'warning'],
    'an event before it': [{ type: 'system' }, report],
    'an event after it': [report, { type: 'system' }],
    'an earlier report': [envelope(done, { usage, total_cost_usd: 0.01 }), report],
  };
  for (const [name, events] of Object.entries(lines)) {
    for (const mode of keys) {
      const result = await decodeAgent(connected(mode), output(events), '');
      rejected(result, 'invalid_output');
      // The amount is unknown and not zero.
      assert.deepEqual(result.usage, missing, `${mode}: ${name}`);
    }
    const result = await decodeAgent(connected('subscription'), output(events), '');
    assert.deepEqual([result.problem, result.summary], [undefined, done.summary], name);
    assert.equal(result.usage.reported_usd, 0.03, name);
  }
  // Within one line, no format separates the two.
  for (const line of [`warning ${text}`, `${text} warning`, `${text}${text}`]) {
    for (const mode of [...keys, 'subscription'] as const) {
      const result = await decodeAgent(connected(mode), output([line]), '');
      rejected(result, 'invalid_output');
      assert.deepEqual(result.usage, missing, `${mode}: ${line}`);
    }
  }
});

test('a report that names both a success and an error is a failure and keeps its amount', async () => {
  const usage = { input_tokens: 8, output_tokens: 3 };
  const error = { is_error: true, result: 'API Error: 500', usage, total_cost_usd: 0.03 };
  const failed = envelope(done, error);
  const success = envelope(done, { usage, total_cost_usd: 0.01 });
  const cases: [Credential['mode'], unknown[]][] = [
    ['api-key', [failed]],
    ['bedrock', [failed]],
    ['subscription', [failed]],
    ['subscription', [failed, 'warning']],
    ['subscription', [success, failed]],
  ];
  for (const [mode, events] of cases) {
    for (const code of [0, 1]) {
      const result = await decodeAgent(connected(mode), output(events, code), '');
      rejected(result, 'cli');
      assert.equal(result.usage.reported_usd, 0.03, `${mode}: ${JSON.stringify(events)}`);
    }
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

test('a limit of an organization and a busy service each get the advice that fits', () => {
  const codex = (message: string): object => ({ type: 'turn.failed', error: { message } });
  const claude = { is_error: true, result: 'API Error: 529', api_error_type: 'overloaded_error' };
  const cap =
    'You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.';
  const cases: [object, string, RegExp][] = [
    [codex(cap), 'limit', /組織の上限/],
    [codex('Selected model is at capacity. Please try a different model.'), 'cli', /混雑.*時間を置いて/],
    [envelope(null, claude), 'cli', /混雑.*時間を置いて/],
    [codex('stream disconnected'), 'cli', /指定のモデル.*接続先/],
  ];
  for (const [event, code, advice] of cases) rejected(classify(output([event], 1)), code, advice);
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
  assert.deepEqual((await decode(request, { ...choice, missing: [] })).choice, choice);
  for (const invalid of [
    { ...choice, name: 'other' },
    { ...choice, reason: '' },
    { ...choice, image: 'x' },
  ]) {
    rejected(await decode(request, invalid), 'invalid_output', /作業環境を一つ/);
  }
});

test('a selection without a suitable option names what is missing', async () => {
  const request = sample('choose', { options: [{ name: 'node', context: 'node' }] });
  const missing = ['Java 21 を含む作業環境の登録'];
  const none = { name: '', reason: 'Java を使える候補がありません。', missing };
  assert.deepEqual((await decode(request, none)).choice, none);
  for (const invalid of [
    { ...none, missing: [] },
    { ...none, missing: undefined },
    { ...none, missing: [''] },
    { ...none, missing: 'Java' },
    { ...none, reason: '' },
    // A name beside the list leaves open whether the environment can be used.
    { ...none, name: 'node' },
    { ...none, name: 'java' },
    { missing, reason: none.reason },
  ]) {
    rejected(await decode(request, invalid), 'invalid_output', /不足を missing に/);
  }
});

test('a selection between places settles one that was offered', async () => {
  const options = [{ name: 'node', context: 'node' }];
  const request = sample('choose', { options, places: [{ path: 'apps/shop' }, { path: 'tools/report' }] });
  const choice = { name: 'node', reason: '会計画面の変更です。', places: ['apps/shop'] };
  assert.deepEqual((await decode(request, { ...choice, missing: [] })).choice, choice);
  const none = { name: '', reason: '集計が2か所にあります。', missing: ['どちらの集計か'], places: [] };
  assert.deepEqual((await decode(request, none)).choice, none);
  for (const invalid of [
    { ...choice, places: [] },
    { ...choice, places: undefined },
    { ...choice, places: ['docs'] },
    { ...choice, places: 'apps/shop' },
    { ...choice, places: ['apps/shop', 'apps/shop'] },
    { ...none, places: ['docs'] },
  ]) {
    rejected(await decode(request, invalid), 'invalid_output', /places には、提示された path/);
  }
  const single = sample('choose', { options });
  rejected(await decode(single, choice), 'invalid_output', /^(?!.*places).*作業環境を一つ/);
});

const unmet = {
  feature: '在庫の照会',
  reason: '現在の在庫数を答える依頼です。',
  done: '手元の表では 5 個です。',
  remaining: '現在の在庫数を照会して回答してください。',
};

/** Adds a skill, which can ask for something that does not exist here. */
function guided(request: Request): Request {
  return { ...request, context: { ...request.context, skills: { audit: document('在庫の調べ方') } } };
}

/** An answer that stands, although a point is still open. */
const stockReply = {
  reason: '在庫の質問です。',
  evidence: [],
  assumptions: [],
  unknowns: ['棚ごとの内訳は未確認です。'],
  answer: '手元の表では 5 個です。',
};

/** One complete answer for each stage that can report unmet work. */
const complete: [Request, keyof Result, Record<string, unknown>][] = [
  [sample('respond', { mode: 'research' }), 'response', stockReply],
  [
    sample('plan'),
    'brief',
    {
      goal: '順に登録する',
      criteria: ['登録した順に入る'],
      approach: ['明細を順に処理する'],
      excludes: [],
      question: '',
      parallel: false,
    },
  ],
  [sample('replan'), 'schedule', { reason: '保存処理を先に直します。', groups: [['保存処理を直す']] }],
  [sample('implement'), 'summary', done],
  [sample('observe', { lens: 'scope' }), 'observation', { summary: '差分を確認しました。', signals: [] }],
  [
    sample('review', { lens: 'scope' }),
    'opinion',
    { verdict: 'unsure', summary: '在庫数を確かめられません。', findings: [] },
  ],
  [
    decision(),
    'judgment',
    { verdict: 'unsure', action: '在庫数を確かめられません。', responses: [], corrections: [] },
  ],
];

test('every working stage can report required work that could not be done', async () => {
  for (const [request, field, answer] of complete) {
    const label = request.stage;
    const usual = await decode(request, answer);
    assert.ok(usual[field] !== undefined, label);
    // The field changes nothing while there is nothing to report.
    assert.deepEqual(await decode(guided(request), answer), usual, label);
    assert.deepEqual(await decode(guided(request), { ...answer, unmet: [] }), usual, label);

    const reported = await decode(guided(request), { ...answer, unmet: [unmet] });
    assert.deepEqual(reported, { ...usual, unmet: [unmet] }, label);
    // Whoever does not hold the task for it cannot take it for a success.
    assert.throws(() => validateResult(reported, request.stage), label);
    // A consultation has the field in any case.
    if (request.stage === 'respond') continue;
    // Without the field in the reply format it is unknown, like any other.
    rejected(await decode(request, { ...answer, unmet: [unmet] }), 'invalid_output');
    rejected(await decode(request, { ...answer, unmet: [] }), 'invalid_output');
  }
});

test('a consultation without any skill can report required work, but open points do not stop it', async () => {
  const request = sample('respond', { mode: 'research' });
  const usual = { response: stockReply, usage: unused };
  assert.deepEqual(await decode(request, { ...stockReply, unmet: [] }), usual);
  // The bundled example leaves the field out.
  assert.deepEqual(await decode(request, stockReply), usual);

  const reported = await decode(request, { ...stockReply, unmet: [unmet] });
  assert.deepEqual(reported, { ...usual, unmet: [unmet] });
  assert.throws(() => validateResult(reported, 'respond'));
  rejected(await decode(request, { ...stockReply, unmet: null }), 'invalid_output', /remaining が必要です/);
});

test('an answer of a person can complete the reported work or leave it open', async () => {
  const answer = '照会した結果は 7 個です。';
  const answers = { 'unmet-00000003': { question: unmet.remaining, answer, revision: 4 } };
  const request = sample('respond', { mode: 'research', answers });
  const citation = { criterion: 0, source: '@request', line: 0, quote: answer, fact: '人が照会した在庫数' };
  const reply = { ...stockReply, evidence: [citation], unknowns: [], answer: '現在の在庫は 7 個です。' };
  assert.deepEqual(await decode(request, { ...reply, unmet: [] }), {
    // The answer follows the title, the request and its one criterion.
    response: { ...reply, evidence: [{ ...citation, line: 4 }] },
    usage: unused,
  });
  assert.deepEqual((await decode(request, { ...stockReply, unmet: [unmet] })).unmet, [unmet]);
});

test('a feature that is known to be missing is enough for a report', async () => {
  const request = sample('review', { lens: 'scope' });
  request.context.unavailable = [{ kind: 'mcp', name: 'stock', source: 'team/mcp.yaml' }];
  const opinion = { verdict: 'unsure', summary: '在庫数を確かめられません。', findings: [] };
  assert.deepEqual((await decode(request, { ...opinion, unmet: [unmet] })).unmet, [unmet]);
});

test('a report survives a defect of the unfinished outcome beside it', async () => {
  const alone = { unmet: [unmet], usage: unused };
  const invented = { source: 'src/save.mjs', criterion: 0, line: 1, quote: '在庫は 5 個', fact: '在庫数' };
  const cases: [Request, object][] = [
    [
      sample('respond', { mode: 'research' }),
      { reason: '在庫の質問です。', evidence: [invented], assumptions: [], unknowns: [], answer: '5 個です。' },
    ],
    [sample('plan'), { goal: '', criteria: [], approach: [], excludes: [], question: '', parallel: false }],
    [sample('implement'), { summary: '', dependency: '', question: '' }],
    // A pass would stand for the missing part as well.
    [sample('review', { lens: 'scope' }), { verdict: 'pass', summary: '確認しました。', findings: [] }],
    [decision(), { verdict: 'pass', action: '確認しました。', responses: [], corrections: [] }],
  ];
  for (const [request, answer] of cases) {
    const result = await decode(guided(request), { ...answer, unmet: [unmet] });
    assert.deepEqual(result, alone, request.stage);
  }
});

test('an unclear report is returned to its author', async () => {
  const request = guided(sample('implement', { can_report_dependency: true }));
  for (const invalid of [
    null,
    'なし',
    [{ ...unmet, feature: '' }],
    [{ ...unmet, remaining: '一行目\n二行目' }],
    [{ ...unmet, url: 'https://example.invalid' }],
    [{ feature: unmet.feature, reason: unmet.reason, remaining: unmet.remaining }],
  ]) {
    rejected(await decode(request, { ...done, unmet: invalid }), 'invalid_output', /remaining が必要です/);
  }
  // A person would only see one of the two.
  for (const other of [{ question: '何回にしますか？' }, { dependency: '型の変更が先に必要です。' }]) {
    const mixed = { ...done, ...other, unmet: [unmet] };
    rejected(await decode(request, mixed), 'invalid_output', /同時に使えません/);
  }
});

test('a proposed operation and a selection cannot report unmet work', async () => {
  const probe = guided(sample('observe', { lens: 'counterexample' }));
  const proposal = { summary: '2件目の例外', probe_input: '{"a":1}', unmet: [unmet] };
  rejected(await decode(probe, proposal), 'invalid_output', /実測したい操作/);
  const choose = guided(sample('choose', { options: [{ name: 'node', context: 'node' }] }));
  const choice = { name: 'node', reason: 'Node.js のプロジェクトです。', unmet: [unmet] };
  rejected(await decode(choose, choice), 'invalid_output', /作業環境を一つ/);
});

test('an answer can cite a file of the packed skills only if the pack is at hand', async () => {
  const request = sample('respond', { mode: 'research' });
  const source = '@guide:skills/audit/references/table.md';
  const citation = { criterion: 0, source, line: 0, quote: '部品A | 5', fact: '表の在庫数' };
  const reply = {
    reason: '在庫の質問です。',
    evidence: [citation],
    assumptions: [],
    unknowns: [],
    answer: '表では 5 個です。',
  };
  const out = output([envelope(reply)]);
  const pack = { 'skills/audit/references/table.md': file('品名 | 数\n部品A | 5\n') };
  const { response } = await decodeAgent(request, out, '', pack);
  assert.deepEqual(response?.evidence, [{ ...citation, line: 2 }]);
  const other = { 'skills/audit/references/table.md': file('品名 | 数\n部品A | 7\n') };
  rejected(await decodeAgent(request, out, '', other), 'invalid_output', /引用が原文にありません/);
  rejected(await decodeAgent(request, out, ''), 'invalid_output', /選択済みの資料/);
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
