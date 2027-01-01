import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';
import type { Instructions, Result } from '@sacty/contracts/job';
import { type Judgment, Lens, type Reports, type Stage } from '@sacty/contracts/policy';
import type { Files } from '@sacty/contracts/worktree';
import { describeFiles, packDigest } from '@sacty/domain/job';
import { bindObservation, deliverableKind } from '@sacty/domain/policy';
import { fileData } from '@sacty/system/worktree/files';

import { execute } from '../src/execute.js';
import { digest, file, sample } from './prompt/requests.js';

const root = join(import.meta.dirname, '../../..');
const providers: ProviderName[] = ['claude', 'codex'];
const stock = 'src/stock.mjs';
const about = {
  title: '出庫後の残数',
  request: '在庫を超える出庫でも負の残数を表示しない。',
  criteria: ['在庫が足りないときは 0 を表示する'],
};
const candidate: Partial<Instructions> = {
  patch: '+candidate-patch\n',
  candidate_digest: digest,
  evidence: [{ command: ['node', '--test'], exit: 0, output: 'ok', truncated: false, duration_ms: 1 }],
};

/** The files of a skill. They reach the lookup even if the project has no source. */
const pack: Files = {
  'skills/audit/SKILL.md': file('在庫表の調べ方\n'),
  'skills/audit/data/table.csv': file('item,count\nR-1,3\n'),
};

const files: Files = {};
let bin = '';

// The demo image installs the same script under the names of both CLIs.
before(async () => {
  for (const name of [stock, 'test/stock.test.mjs']) {
    files[name] = file(await readFile(join(root, 'examples/stock', name)));
  }
  bin = await mkdtemp(join(tmpdir(), 'sacty-demo-'));
  const script = `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'docker/demo-cli.mjs')}' "$@"\n`;
  for (const name of providers) await writeFile(join(bin, name), script, { mode: 0o700 });
  process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
});
after(() => rm(bin, { recursive: true, force: true }));

/** Runs one stage as the container does. The request and the result are both validated. */
async function start(
  provider: ProviderName,
  stage: Stage,
  input: Partial<Instructions>,
  sources: Files = files,
  skills?: Files,
): Promise<Result> {
  const request = { ...sample(stage, { ...about, ...input }, provider), files: sources };
  if (skills !== undefined) {
    const audit = { source: 'team/skills', text: '', locked: false, packed: true as const };
    request.context = { rules: [], skills: { audit }, pack: packDigest(describeFiles(skills)) };
  }
  const result = await execute(request, undefined, undefined, skills);
  assert.deepEqual(result.problem, undefined, `${stage} ${input.mode ?? input.lens ?? ''}`);
  return result;
}

/** Returns the files after the edit of the author. */
async function edit(provider: ProviderName, input: Partial<Instructions>, sources: Files): Promise<Files> {
  const { changes = {} } = await start(provider, 'implement', input, sources);
  assert.deepEqual(Object.keys(changes), [stock]);
  const changed = changes[stock];
  assert.ok(changed);
  return { ...sources, [stock]: changed };
}

function text(sources: Files): string {
  const source = sources[stock];
  assert.ok(source);
  return fileData(source).toString();
}

/** Lets every observer report on the change before the decision. */
async function judge(provider: ProviderName, input: Partial<Instructions>, sources: Files): Promise<Judgment> {
  const reports: Reports = {};
  for (const lens of Object.values(Lens)) {
    const { observation } = await start(provider, 'observe', { ...input, ...candidate, lens }, sources);
    assert.ok(observation);
    reports[lens] = bindObservation(observation, lens, digest);
  }
  const { judgment } = await start(provider, 'decide', { ...input, ...candidate, reports }, sources);
  assert.ok(judgment);
  return judgment;
}

for (const provider of providers) {
  test(`the bundled example delivers every kind of consultation as ${provider}`, async () => {
    const references = [{ ref: 'trial', text: '現在の計算は −3 個を返します。' }];
    const cases: [string, Partial<Instructions>][] = [
      ['research', { mode: 'ask' }],
      ['epic', { mode: 'ask', references }],
      ['research', { mode: 'research' }],
      ['research', { mode: 'research', title: '再発防止の知識案', references }],
      ['epic', { mode: 'epic' }],
      ['research-epic', { mode: 'research-epic' }],
      ['page', { mode: 'page' }],
      ['plan', { mode: 'plan' }],
      ['plan', { mode: 'plan', criteria: [] }],
    ];
    for (const [kind, input] of cases) {
      const { response } = await start(provider, 'respond', input);
      assert.ok(response);
      assert.equal(deliverableKind(response), kind);
    }
    const { response } = await start(provider, 'respond', { mode: 'ask' });
    assert.deepEqual(
      response?.evidence.map(({ source, line }) => [source, line]),
      [
        [stock, 3],
        ['test/stock.test.mjs', 14],
      ],
    );
  });

  test(`the bundled example cites only what it was given as ${provider}`, async () => {
    const original = text(files);
    const other = { ...files, [stock]: file(original.replace('current - count', 'current')) };
    const incomplete = Object.fromEntries(Object.entries(files).filter(([name]) => name !== stock));
    const notes = { notes_only: true };
    const without: [string, Partial<Instructions>, Files, Files?][] = [
      ['no material', notes, {}],
      ['only a skill', notes, {}, pack],
      ['another request', { ...notes, title: '発注が必要な品番' }, {}, pack],
      ['another source', {}, other],
      ['a missing source', {}, incomplete],
    ];
    for (const [name, input, sources, skills] of without) {
      for (const mode of ['ask', 'research'] as const) {
        const { response, unmet } = await start(provider, 'respond', { ...input, mode }, sources, skills);
        assert.ok(response, name);
        assert.equal(unmet, undefined, name);
        assert.equal(deliverableKind(response), 'research', name);
        assert.deepEqual(response.evidence, [], name);
        assert.equal(response.unknowns.length, 1, name);
        assert.match(response.answer, /答えられません/, name);
      }
      for (const mode of ['epic', 'research-epic', 'page'] as const) {
        const { response, unmet } = await start(provider, 'respond', { ...input, mode }, sources, skills);
        assert.equal(response, undefined, `${name} ${mode}`);
        assert.equal(unmet?.length, 1, `${name} ${mode}`);
      }
    }

    // The line belongs to the source at hand, and skills do not get in the way.
    const moved = { ...files, [stock]: file(`// 追記\n${original}`) };
    const { response } = await start(provider, 'respond', { mode: 'ask' }, moved, pack);
    assert.deepEqual(
      response?.evidence.map(({ source, line }) => [source, line]),
      [
        [stock, 4],
        ['test/stock.test.mjs', 14],
      ],
    );

    // An earlier result is a source of its own. A withheld one is not.
    const reference = { ref: 'trial', text: '現在の計算は −3 個を返します。' };
    const earlier = { ...notes, mode: 'ask' as const, references: [reference] };
    const planned = await start(provider, 'respond', earlier, {}, pack);
    assert.deepEqual(
      planned.response?.evidence.map(({ source }) => source),
      ['@1'],
    );
    const hidden = { ...earlier, references: [{ ...reference, withheld: true }] };
    assert.deepEqual((await start(provider, 'respond', hidden, {}, pack)).response?.evidence, []);
  });

  test(`the bundled example prepares a change as ${provider}`, async () => {
    const options = [
      { name: 'node', context: 'stock' },
      { name: 'spare', context: 'stock' },
    ];
    assert.equal((await start(provider, 'choose', { options }, {})).choice?.name, 'node');
    const places = [{ path: 'src' }, { path: 'tools' }];
    assert.deepEqual((await start(provider, 'choose', { options, places }, {})).choice?.places, ['src']);
    assert.deepEqual((await start(provider, 'plan', {})).brief?.criteria, about.criteria);
    const order = { trigger: '残数の下限を先に決める必要があります。' };
    assert.equal((await start(provider, 'replan', { work_order: order })).schedule?.groups.length, 1);
    const open = { title: '着手前の在庫確認', can_report_dependency: true };
    assert.match((await start(provider, 'implement', open)).question ?? '', /下限はいくつ/);
  });

  test(`the bundled example completes a change as ${provider}`, async () => {
    const changed = await edit(provider, {}, files);
    assert.match(text(changed), /return Math\.max\(0, current - count\);/);
    assert.equal((await judge(provider, {}, changed)).verdict, 'pass');
    for (const lens of Object.values(Lens)) {
      const { opinion } = await start(provider, 'review', { ...candidate, lens }, changed);
      assert.equal(opinion?.verdict, 'pass');
    }
    const probe = { ...candidate, lens: 'counterexample', probe_guide: '残数を計算する操作です。' };
    const { observation } = await start(provider, 'observe', probe, changed);
    assert.deepEqual(observation?.signals, []);
    assert.equal(observation?.probe_input, undefined);
  });

  test(`the bundled example repairs a change after an answer as ${provider}`, async () => {
    const title = '負の在庫の扱い';
    const first = await edit(provider, { title }, files);
    const asked = await judge(provider, { title }, first);
    assert.equal(asked.verdict, 'unsure');

    const answer = 'いいえ。元の計算を残してください。';
    const answered = { title, answers: { stock: { question: asked.action, answer } } };
    const change = await judge(provider, answered, first);
    assert.equal(change.verdict, 'change');
    assert.equal(change.corrections?.[0]?.source, answer);

    const second = await edit(provider, answered, first);
    assert.match(text(second), /current < 0 \? current - count/);
    assert.equal((await judge(provider, answered, second)).verdict, 'pass');
  });
}
