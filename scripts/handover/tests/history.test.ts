import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { readPricing } from '@sacty/config/pricing';
import { standardPrices } from '@sacty/config/pricing/standard';
import { fixPrices, priceUsage } from '@sacty/domain/pricing';

import {
  amount,
  describeRows,
  environmentProblem,
  expectedRows,
  fixtureTokens,
  follows,
  halvedPrices,
  type Row,
} from '../history.js';
import { findInJournal } from '../journal.js';

// コンテナを使わずに確かめられる範囲。全体は scripts/test-handover.sh で実行する。

test('試行の金額は、種類ごとの単価から求める', () => {
  assert.equal(amount({ input: 1, cache_read: 0.05, output: 5 }, 'codex'), 12_150);
  const rates = { input: 2, cache_read: 0.1, cache_write_short: 2.5, output: 10 };
  assert.equal(amount(rates, 'claude'), 24_800);
  // 足りない単価を 0 とみなすと、誤った期待値で合格する。
  assert.ok(Number.isNaN(amount({ input: 1, output: 5 }, 'codex')));
});

test('期待する金額は、内蔵と半額の単価のどちらでも製品の計算と一致する', async () => {
  const { file, prices } = halvedPrices(standardPrices());
  const env = { SACTY_PRICING_JSON: JSON.stringify(file) };
  const cases = [
    { pricing: await readPricing({ env: {}, backends: ['local'] }), rows: expectedRows(standardPrices()) },
    { pricing: await readPricing({ env, backends: ['local'] }), rows: expectedRows(prices) },
  ];
  for (const { pricing, rows } of cases) {
    for (const provider of ['codex', 'claude'] as const) {
      for (const { model, micro } of [rows.implement(provider), ...rows.judge(provider)]) {
        const tokens = { cache_write_short: 0, cache_write_long: 0, ...fixtureTokens[provider] };
        const { usd = Number.NaN, partial } = priceUsage(
          { input_tokens: 0, output_tokens: 0, details: { status: 'reported', models: [{ model, tokens }] } },
          { provider, model, auth: 'api-key' },
          fixPrices(pricing, 'local', provider),
        );
        assert.deepEqual([Math.round(usd * 1_000_000), partial], [micro, undefined], model);
      }
    }
  }
  const [before, after] = cases.map(({ rows }) => rows.implement('claude').micro ?? 0);
  assert.ok(after < before);
});

test('終わる順が決まらない試行だけを並べ替え、担当が替わる順は残す', () => {
  const row = (provider: Row['provider'], lens: string, rest: Partial<Row> = {}): Row => {
    return { provider, model: 'm', stage: 'observe', lens, micro: 1, ...rest };
  };
  const failed = { code: 'provider_quota', micro: undefined };
  const rows = [row('codex', 'scope', failed), row('codex', 'acceptance', failed), row('claude', 'scope')];
  assert.deepEqual(describeRows(rows), [
    'codex m observe/acceptance provider_quota 不明',
    'codex m observe/scope provider_quota 不明',
    'claude m observe/scope ok 1',
  ]);
  assert.notDeepEqual(describeRows(rows.toReversed()), describeRows(rows));
  // 0 と不明は別の結果になる。
  const amounts = [0, undefined].map((micro) => describeRows([row('codex', 'scope', { micro })]));
  assert.deepEqual(amounts, [['codex m observe/scope ok 0'], ['codex m observe/scope ok 不明']]);
});

test('出来事は、間にほかの出来事があっても順番で確かめる', () => {
  const wanted = ['handover', 'rotate', 'reserved'];
  assert.ok(follows(['handover', 'retained', 'handover', 'rotate', 'cleaned', 'reserved'], wanted));
  assert.ok(!follows(['rotate', 'handover', 'reserved'], wanted));
});

test('環境が見つからないことと、前の環境が残っていることを区別する', () => {
  const problem = (...found: string[]) => environmentProblem(found, 'current');
  assert.equal(problem('current'), undefined);
  assert.match(problem() ?? '', /確認できません。見つかった環境: なし$/);
  // 1 件だけでも、今の試行のものでなければ合格にしない。
  assert.match(problem('old') ?? '', /確認できません。見つかった環境: old$/);
  assert.match(problem('old', 'current') ?? '', /残っています。old$/);
});

test('保存先の検索は、圧縮した原本の中も調べる', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sacty-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'example.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE tasks (body TEXT); CREATE TABLE objects (name TEXT, data BLOB)');
  db.prepare('INSERT INTO tasks VALUES (?)').run('{"title":"残数"}');
  db.prepare('INSERT INTO objects VALUES (?, ?)').run('input', gzipSync('{"value":"synthetic-key"}'));
  db.close();
  assert.deepEqual(findInJournal(file, 'synthetic-key'), ['objects.data']);
  assert.deepEqual(findInJournal(file, '残数'), ['tasks.body']);
  assert.deepEqual(findInJournal(file, 'absent'), []);
});
