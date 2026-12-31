// Runs offline with a synthetic provider. No model or GitHub is used, and a script stands in for Codex.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { decide } from '../../docker/review/filter.mjs';
import { published, reviewPR } from '../../docker/review/github.mjs';
import { defaults, review } from '../../docker/review/review.mjs';
import { codex, digest, record } from '../../docker/review/runner.mjs';
import { bundled, lensJob, skills } from '../../docker/review/viewpoints.mjs';

const range = (prefix, count) => Array.from({ length: count }, (_, i) => prefix + '-' + (i + 1));
const all = [...range('C', 18), ...range('U', 6), ...range('X', 3)];

const snapshot = (kind = 'code') => ({
  kind,
  request: '在庫が 0 なら 0 と表示する',
  diff: '@@ -1 +1 @@\n-show(count);\n+show(count || "なし");\n',
  sources: { 'src/stock.mjs': 'show(count || "なし");\n' },
});
const passed = (id, changes = {}) => ({
  viewpoint: id,
  status: 'passed',
  findings: [],
  not_raised: [],
  out_of_scope_notes: [],
  checked: ['差分全体'],
  limitations: [],
  ...changes,
});
const finding = {
  severity: 'must',
  path: 'src/stock.mjs',
  line: 1,
  title: '0 を表示する',
  condition: '在庫が 0',
  impact: '件数が分からない',
  problem: '0 が「なし」になる',
  likelihood: 'normal',
  impact_level: 'medium',
  evidence: 'show(count || "なし");',
  suggestion: '0 をそのまま渡す',
  confidence: 'high',
};
const issues = [{ id: 'C-1/finding/1' }];
const group = {
  ids: ['C-1/finding/1'],
  title: '0 をそのまま表示する',
  action: 'fix',
  origin: 'unmet',
  severity: 'must',
  reason: '在庫が 0 のとき依頼と異なる',
  requirement: '0 と表示する',
  change: '+show(count || "なし");',
  evidence: 'count || "なし"',
  next: '',
};

function provider(answers = {}) {
  const calls = [];
  const invoke = async (job) => {
    const id = /^担当の参照資料 (\S+)$/m.exec(job.prompt)?.[1] ?? 'selection';
    calls.push(id);
    return { input: digest(job), answer: answers[id] ?? passed(id) };
  };
  return { calls, invoke };
}

test('同梱の全観点を読み、担当には自分の資料だけを渡す', () => {
  const files = readdirSync(join(bundled, 'review-execution/references')).filter((f) => f.endsWith('.md'));
  assert.deepEqual(files.sort(), all.map((id) => id + '.md').sort());
  const pack = skills(undefined, all);
  const loaded = pack.lenses.map((l) => l.id);
  assert.deepEqual(loaded, all);
  for (const lens of pack.lenses) {
    assert.ok(lens.reference.startsWith('# ' + lens.id + ' '), lens.id);
    const { prompt } = lensJob(pack, lens.id, snapshot());
    const given = pack.lenses.filter((l) => prompt.includes(l.reference)).map((l) => l.id);
    assert.deepEqual(given, [lens.id]);
    assert.ok(prompt.includes(pack.execution), lens.id);
    assert.ok(prompt.includes(lens.row), lens.id);
  }
});

test('既定の観点を同梱の資料だけで最後まで実行する', async () => {
  for (const [kind, ids] of Object.entries(defaults)) {
    const { calls, invoke } = provider();
    const result = await review({ snapshot: snapshot(kind), pack: skills(undefined, ids), invoke });
    assert.deepEqual(calls, ids);
    assert.deepEqual(result.viewpoints, ids);
    assert.equal(result.state, 'advisory');
  }
});

test('指定した資料に差し替え、不足を同梱の資料で補わない', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'review-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    'review-dispatch/references/viewpoints.md': '| C-1 | 独自 |\n| C-2 | 資料なし |\n',
    'review-dispatch/references/aggregation.md': '独自の集約\n',
    'review-execution/SKILL.md': '独自の手順\n',
    'review-execution/references/C-1.md': '独自の資料\n',
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const pack = skills(root, ['C-1']);
  assert.equal(pack.execution, '独自の手順');
  assert.equal(pack.aggregation, '独自の集約');
  assert.equal(pack.lenses[0].name, '独自');
  assert.equal(pack.lenses[0].reference, '独自の資料');
  assert.notEqual(pack.revision, skills(undefined, ['C-1']).revision);
  assert.throws(() => skills(root, ['C-2']), { code: 'ENOENT' });
});

test('未対応の観点と対象を拒む', async () => {
  for (const [ids, message] of [
    [undefined, 'invalid_dispatch'],
    [[], 'invalid_dispatch'],
    [['C-1', 'C-1'], 'invalid_dispatch'],
    [['D-1'], 'invalid_viewpoint'],
    [['../C-1'], 'invalid_viewpoint'],
    [['C-19'], 'unknown_viewpoint'],
  ])
    assert.throws(() => skills(undefined, ids), { message });
  const { calls, invoke } = provider();
  const unsupported = review({ snapshot: snapshot('design-doc'), pack: skills(undefined, ['C-1']), invoke });
  await assert.rejects(unsupported, { message: 'invalid_snapshot' });
  assert.deepEqual(calls, []);
});

test('欠けた回答や矛盾した回答を合格にしない', async () => {
  const pack = skills(undefined, ['C-1']);
  const state = async (answer) => {
    const { invoke } = provider({ 'C-1': answer });
    return (await review({ snapshot: snapshot(), pack, invoke })).state;
  };
  assert.equal(await state({ viewpoint: 'C-1' }), 'incomplete');
  assert.equal(await state(passed('C-2')), 'incomplete');
  assert.equal(await state(passed('C-1', { checked: [] })), 'incomplete');
  assert.equal(await state(passed('C-1', { status: 'changes_required' })), 'incomplete');
  assert.equal(await state(passed('C-1', { status: 'failed', limitations: ['資料なし'] })), 'partial');
});

test('根拠を照合できた修正候補だけを残す', async () => {
  const { calls, invoke } = provider({
    'C-1': passed('C-1', { status: 'changes_required', findings: [finding] }),
    selection: { groups: [group] },
  });
  const result = await review({ snapshot: snapshot(), pack: skills(undefined, ['C-1', 'X-1']), invoke });
  assert.deepEqual(calls, ['C-1', 'X-1', 'selection']);
  assert.deepEqual(result.groups, [group]);
  assert.equal(result.state, 'advisory');

  const separate = { ...group, action: 'separate', origin: 'improvement', severity: 'none' };
  assert.deepEqual(decide(snapshot(), issues, { groups: [separate] }), [separate]);
  for (const [change, guard] of [
    [{ requirement: '依頼にない文' }, '要求の引用が一致しない'],
    [{ origin: 'regression', change: '+show(0);' }, '変更行が一致しない'],
    [{ origin: 'improvement' }, '今回必要な修正か未確認'],
    [{ evidence: '存在しない行' }, '変更後の根拠を照合できない'],
  ]) {
    const [checked] = decide(snapshot(), issues, { groups: [{ ...group, ...change }] });
    assert.deepEqual([checked.action, checked.proposed, checked.guard], ['check', 'fix', guard]);
  }
});

test('不正な選別結果を拒む', () => {
  for (const [groups, message] of [
    [[], 'missing_disposition'],
    [[group, group], 'invalid_group'],
    [[{ ...group, ids: ['C-2/finding/1'] }], 'invalid_group'],
    [[{ ...group, severity: 'nit' }], 'invalid_severity'],
    [[{ ...group, action: 'merge' }], 'invalid_selection'],
  ])
    assert.throws(() => decide(snapshot(), issues, { groups }), { message });
});

test('PR の記録に依頼の出所を残し、その依頼だけを担当に渡す', async () => {
  const url = 'https://github.com/example/stock/pull/7';
  const path = 'src/stock.mjs';
  const base = 'a'.repeat(40);
  const requests = { task: 'タスクだけの依頼文', issue: 'Issue だけの依頼文', pr: 'PR だけの依頼文' };
  const replies = {
    pr: JSON.stringify({
      headRefOid: 'b'.repeat(40),
      baseRefOid: base,
      title: '在庫の表示',
      body: requests.pr,
      changedFiles: 1,
      files: [{ path, additions: 1, deletions: 1 }],
    }),
    issue: JSON.stringify({ title: '在庫の表示', body: requests.issue }),
    api: 'diff --git a/' + path + ' b/' + path + '\n' + snapshot().diff,
  };
  const task = {
    state: 'published',
    github: 'example/stock',
    published_url: url,
    base,
    input: { title: '在庫の表示', request: requests.task, criteria: ['0 と表示する'] },
    candidate: { paths: [path] },
  };
  for (const [source, target] of [
    ['task', published(task)],
    ['task', published({ task, criteria: task.input.criteria })],
    ['issue', { url, issue: '42' }],
    ['pr', { url }],
  ]) {
    const prompts = [];
    const { invoke } = provider();
    const result = await reviewPR({
      ...target,
      pack: skills(undefined, ['C-1']),
      read: async ([command]) => replies[command],
      invoke: (job) => {
        prompts.push(job.prompt);
        return invoke(job);
      },
    });
    assert.equal(result.state, 'advisory');
    assert.equal(result.pr.requestSource, source);
    // The recorded value must name the request that the reviewer really received.
    assert.equal(prompts.length, 1);
    const given = Object.keys(requests).filter((name) => prompts[0].includes(requests[name]));
    assert.deepEqual(given, [source]);
  }
});

test('PR のファイル一覧に予約名があれば、差分を読まず担当にも送らない', async () => {
  const attempt = async (path, message) => {
    const files = ['src/stock.mjs', path].map((name) => ({ path: name, additions: 1, deletions: 1 }));
    const pr = {
      headRefOid: 'b'.repeat(40),
      baseRefOid: 'a'.repeat(40),
      title: '在庫の表示',
      body: '0 と表示する',
      changedFiles: files.length,
      files,
    };
    const reads = [];
    const { calls, invoke } = provider();
    const reviewing = reviewPR({
      url: 'https://github.com/example/stock/pull/7',
      pack: skills(undefined, ['C-1']),
      read: async ([command]) => {
        reads.push(command);
        if (command !== 'pr') throw new Error('reached');
        return JSON.stringify(pr);
      },
      invoke,
    });
    await assert.rejects(reviewing, { message }, path);
    assert.deepEqual(calls, [], path);
    return reads;
  };
  for (const path of ['.kouba/rules.md', 'app/.Kouba/rules.md'])
    assert.deepEqual(await attempt(path, 'unsupported_path'), ['pr'], path);
  // A similar name is no reason to refuse, so the same PR goes on to its diff.
  assert.deepEqual(await attempt('docs/.kouba-notes/a.md', 'reached'), ['pr', 'api']);
});

test('画像生成や担当の追加などを無効にして Codex を起動し、予期しない実行があれば回答を使わない', async (t) => {
  const bin = mkdtempSync(join(tmpdir(), 'review-test-'));
  const { PATH } = process.env;
  t.after(() => {
    process.env.PATH = PATH;
    rmSync(bin, { recursive: true, force: true });
  });
  process.env.PATH = bin + delimiter + PATH;
  const script = [
    '#!/bin/sh',
    'cat > /dev/null',
    `printf '%s\\n' "$@" > '${bin}/args'`,
    "printf '{}' > answer.json",
    `cat '${bin}/events'`,
  ];
  writeFileSync(join(bin, 'codex'), script.join('\n') + '\n', { mode: 0o700 });
  const run = (type) => {
    const events = [
      { type: 'item.completed', item: { type } },
      { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } },
    ];
    writeFileSync(join(bin, 'events'), events.map((event) => JSON.stringify(event)).join('\n'));
    return codex({ prompt: '合成の依頼', schema: record({}), model: 'synthetic' });
  };

  assert.deepEqual((await run('agent_message')).answer, {});
  const args = readFileSync(join(bin, 'args'), 'utf8').split('\n');
  const off = args.filter((_, i) => args[i - 1] === '--disable');
  const tools = ['image_generation', 'shell_tool', 'unified_exec', 'shell_snapshot'];
  const others = ['apps', 'plugins', 'hooks', 'memories', 'multi_agent', 'goals'];
  assert.deepEqual(off.sort(), [...tools, ...others].sort());
  const settings = args.filter((_, i) => args[i - 1] === '-c');
  for (const setting of ['agents.enabled=false', 'tools.experimental_request_user_input.enabled=false'])
    assert.ok(settings.includes(setting), setting);

  // The switches do not replace the check of what really ran.
  await assert.rejects(run('command_execution'), { message: 'unexpected_execution' });
});

// A worker thread isolates argv and the exit code without starting a process.
async function cli(...args) {
  const script = new URL('../../docker/review/cli.mjs', import.meta.url);
  const worker = new Worker(script, { argv: ['--pr', 'invalid', ...args], stdout: true, stderr: true });
  return (await Promise.all([text(worker.stdout), text(worker.stderr)])).join('');
}

test('CLI は --skills の省略時だけ同梱の資料を使う', async () => {
  // The CLI loads the material before it rejects this target, and never reaches gh.
  assert.match(await cli(), /invalid_target/);
  assert.match(await cli('--skills', bundled), /invalid_target/);
  assert.match(await cli('--skills', join(bundled, 'missing')), /input_or_provider_error/);
  assert.match(await cli('--skills', ''), /invalid_arguments/);
  assert.match(await cli('--views', 'D-1'), /invalid_viewpoint/);
});
