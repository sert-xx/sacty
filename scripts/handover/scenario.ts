import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { standardPrices } from '@sacty/config/pricing/standard';
import type { Detail, Task } from '@sacty/contracts/task';
import { name as containerName } from '@sacty/domain/job';

import { type Controller, type Environment, execute } from './controller.js';
import {
  describeRows,
  environmentProblem,
  expectedRows,
  follows,
  halvedPrices,
  recordedRows,
  type Row,
} from './history.js';

export interface Parts {
  /** 両方の AI を登録した設定。 */
  both: Controller;
  /** Codex だけを登録した設定。保存先も別にする。 */
  codexOnly: Controller;
  /** 依頼の対象になる、合成のリポジトリ。 */
  repo: string;
  /** 取り出したパッチを試す場所。 */
  dir: string;
  /** この試験のイメージで今あるコンテナの名前。 */
  containers: () => Promise<string[]>;
  report: (line: string) => void;
}

/** 鍵の末尾が、模擬の API の応答を決める。意味は docker/test-outage.mjs にある。 */
function keys(codex: string, claude: string): Environment['keys'] {
  return {
    codex: codex && `synthetic-codex-${codex}`,
    claude: claude && `synthetic-claude-${claude}`,
  };
}

/** 後片付けに使う環境。どの工程が残っていても、失敗を増やさない。 */
export const working: Environment = { keys: keys('ok', 'ok') };

/** 鍵がなく、AI に何も送らずに終わった試行。金額は不明でなく 0 になる。 */
const noKey = { code: 'provider_auth', micro: 0 };
const switched = ['handover', 'rotate', 'cleaned', 'reserved'];

/** 1 つの依頼に対する人の操作と、その後に増えた記録。 */
class Followed {
  detail: Detail;
  readonly #controller: Controller;
  readonly #report: Parts['report'];

  private constructor(controller: Controller, detail: Detail, report: Parts['report']) {
    this.#controller = controller;
    this.detail = detail;
    this.#report = report;
  }

  static async create(controller: Controller, report: Parts['report']): Promise<Followed> {
    const request = ['-title', '出庫後の残数を表示する', '-criterion', '在庫不足のとき 0 を表示する'];
    const { id } = await controller.json<Task>('create', '-project', 'stock', '-mode', 'quick', ...request);
    return new Followed(controller, await controller.json<Detail>('show', id), report);
  }

  /** 保存された今の状態。人が見た版は変えない。 */
  look(): Promise<Detail> {
    return this.#controller.json<Detail>('show', this.detail.task.id);
  }

  /** 最後に見た版に対して操作する。 */
  async act(kind: string, ...options: readonly string[]): Promise<void> {
    const { id, revision } = this.detail.task;
    await this.#controller.text(kind, id, '-rev', String(revision), ...options);
    this.detail = await this.look();
  }

  /** 新しい進行プロセスで人の番になるまで進め、増えた試行の行と出来事を返す。 */
  async advance(environment: Environment): Promise<{ rows: string[]; kinds: string[] }> {
    const { task: before } = this.detail;
    await this.#controller.drain(environment);
    this.detail = await this.look();
    const { history, task } = this.detail;
    const { attempts = [], problem, reworks, retries, runs, stage, state, verifications = [] } = task;
    const rows = describeRows(recordedRows(attempts.slice(before.attempts?.length ?? 0)));
    this.#report(`handover ${JSON.stringify({ state, stage, problem: problem?.code ?? null, runs, rows })}`);

    // 検証を除く予約に 1 行ずつ対応する。再起動や切替で、増えも減りもしない。
    assert.equal(new Set(attempts.map(({ id }) => id)).size, attempts.length, '試行の ID が重複しています');
    assert.equal(attempts.length + verifications.length, runs, '予約した試行の数と記録が合いません');
    assert.deepEqual({ reworks, retries }, { reworks: 0, retries: 0 }, '切替が修正の機会を減らしました');
    const kinds = history.filter(({ revision }) => revision > before.revision).map(({ kind }) => kind);
    return { rows, kinds };
  }

  /** 結果がそろっても、承認は人がやり直す。 */
  confirmReady(): void {
    const { actions, task } = this.detail;
    assert.deepEqual([task.state, task.problem], ['ready', undefined]);
    assert.ok(actions.includes('accept'), '承認を選べません');
  }

  patch(): Promise<string> {
    return this.#controller.text('patch', this.detail.task.id);
  }
}

/** 1 本の依頼を、両方向の切替、両方の停止、強制終了の後も続ける。片方だけの登録と、理由が確定しない上限では止める。 */
export async function checkHandover(parts: Parts): Promise<void> {
  const { both, codexOnly, containers, report } = parts;
  const standard = expectedRows(standardPrices());
  const halved = halvedPrices(standardPrices());
  const later = expectedRows(halved.prices);
  const expected: Row[] = [];
  const request = await Followed.create(both, report);

  /** 増えた行を期待と比べ、最後の合計の確認にも使う。 */
  const compare = (rows: string[], wanted: Row[]): void => {
    assert.deepEqual(rows, describeRows(wanted));
    expected.push(...wanted);
  };

  await step(report, '段 0 両方を使える', async () => {
    const { rows } = await request.advance(working);
    compare(rows, [standard.implement('codex'), ...standard.judge('codex')]);
    request.confirmReady();
    await request.act('accept');
  });

  await step(report, '段 1 並行する確認を Claude Code が引き継ぐ', async () => {
    const { candidate } = request.detail.task;
    await request.act('amend', '-criterion', '在庫と出庫数が同じときも 0 を表示する');
    const { rows, kinds } = await request.advance({ keys: keys('', 'ok') });
    compare(rows, [...standard.observe('codex', noKey), ...standard.judge('claude')]);
    assert.ok(follows(kinds, switched), `環境を作り直していません。${kinds.join(' ')}`);
    assert.equal(request.detail.task.candidate?.id, candidate?.id, '実装をやり直しました');
    request.confirmReady();
  });

  await step(report, '段 2 編集の途中で止まった実装を Codex が引き継ぐ', async () => {
    await request.act('revise', '-note', '負の在庫は元の計算を残してください。');
    const { rows, kinds } = await request.advance({ keys: keys('ok', 'midway') });
    // 編集までに使った分は報告されているので、失敗した試行にも金額が付く。
    const interrupted = standard.implement('claude', { code: 'provider_quota' });
    compare(rows, [interrupted, standard.implement('codex'), ...standard.judge('codex')]);
    assert.ok(follows(kinds, switched), `環境を作り直していません。${kinds.join(' ')}`);
    request.confirmReady();
    await request.act('accept');
    const patch = await request.patch();
    assert.ok(!patch.includes('unfinished'), '採用していない途中の編集が残っています');
    // 承認済みの差分の上に指摘を反映できたときだけ、負の在庫が元の計算に戻る。
    assert.deepEqual(await remainingWith(parts, 'kept', patch), [0, 5, -1, -3]);
  });

  await step(report, '段 3 両方が使えなければ、同じ仕事を残して止まる', async () => {
    const { candidate } = request.detail.task;
    await request.act('revise', '-note', '負の在庫も 0 と表示してください。');
    const { rows } = await request.advance({ keys: keys('', '') });
    compare(rows, [standard.implement('codex', noKey), standard.implement('claude', noKey)]);
    const { task } = request.detail;
    assert.deepEqual([task.state, task.stage], ['blocked', 'implement']);
    assert.equal(task.problem?.code, 'providers_unavailable');
    assert.equal(task.candidate?.id, candidate?.id, '完了済みの版を失いました');
    // 起動し直しただけでは、何も再投入しない。
    await request.advance({ keys: keys('', '') });
    assert.deepEqual(request.detail.task, task);
  });

  await step(report, '段 4 強制終了の後も、動いていた試行をそのまま採用する', async () => {
    await request.act('retry');
    both.start({ keys: keys('', 'slow') });
    const active = await both.until(async () => {
      const { active: current } = (await request.look()).task;
      return current?.agent?.provider === 'claude' && current.confirmed ? current : undefined;
    });
    // 件数でなく名前で比べる。ここで見つかることが、最後の「残っていない」の根拠にもなる。
    const running = await containers();
    const trouble = environmentProblem(running, containerName(active.spec));
    assert.ok(trouble === undefined, trouble);
    await both.kill();
    assert.deepEqual(await containers(), running, '制御の終了で、作業中の環境まで消えました');

    // 予約の後に替えた単価は、次の予約から効く。
    const pricing = JSON.stringify(halved.file);
    const { rows } = await request.advance({ keys: keys('', 'ok'), pricing });
    compare(rows, [standard.implement('codex', noKey), standard.implement('claude'), ...later.judge('claude')]);
    const { attempts = [], candidate } = request.detail.task;
    assert.equal(candidate?.id, active.spec.id, '止めた試行の結果を採用していません');
    assert.equal(attempts.filter(({ id }) => id === active.spec.id).length, 1);
    request.confirmReady();
    await request.act('accept');
    assert.deepEqual(await remainingWith(parts, 'floored', await request.patch()), [0, 5, 0, 0]);
    confirmTotal(request.detail, expected);
  });

  await step(report, '段 5 片方だけの登録では、もう一方の鍵があっても使わない', async () => {
    const single = await Followed.create(codexOnly, report);
    const { rows } = await single.advance({ keys: keys('', 'ok') });
    assert.deepEqual(rows, describeRows([standard.implement('codex', noKey)]));
    const { problem, state } = single.detail.task;
    assert.deepEqual([state, problem?.code], ['blocked', 'providers_unavailable']);
  });

  await step(report, '段 6 Codex の鍵の上限では、両方の登録があっても止まる', async () => {
    const held = await Followed.create(both, report);
    const { rows } = await held.advance({ keys: keys('spent', 'ok') });
    // 送った後に止まり、使用量の報告もないので、金額は 0 でなく不明になる。
    const limited = { code: 'limit', micro: undefined };
    assert.deepEqual(rows, describeRows([standard.implement('codex', limited)]));
    const { problem, state } = held.detail.task;
    assert.deepEqual([state, problem?.code], ['blocked', 'limit']);
  });

  await step(report, '段 7 実装中の担当交代は実行環境を回収し、確認担当を替えない', async () => {
    const switched = await Followed.create(both, report);
    both.start({ keys: keys('slow', 'ok') });
    const first = await both.until(async () => {
      const { active } = (await switched.look()).task;
      if (active?.spec.stage === 'implement' && active.agent?.provider === 'codex' && active.confirmed)
        return active;
    });
    await both.kill();
    switched.detail = await switched.look();
    const old = containerName(first.spec);
    assert.ok((await containers()).includes(old));
    await switched.act('reassign', '-stage', 'implement', '-provider', 'claude', '-restart');
    assert.equal(switched.detail.task.state, 'stopping');
    const { rows, kinds } = await switched.advance(working);
    assert.deepEqual(
      rows,
      describeRows([
        standard.implement('codex', { code: 'reassigned', micro: undefined }),
        standard.implement('claude'),
        ...standard.judge('codex'),
      ]),
    );
    assert.ok(follows(kinds, ['cleaned', 'reserved']));
    switched.confirmReady();
    const { attempts = [], candidate } = switched.detail.task;
    const previous = attempts.find((a) => a.id === first.spec.id);
    assert.deepEqual(
      [previous?.code, previous?.usage.status, previous?.usage.usd],
      ['reassigned', 'unobserved', undefined],
    );
    assert.equal(switched.detail.cost?.unknown, 1);
    assert.ok(candidate && candidate.id !== first.spec.id);
    assert.ok(!(await containers()).includes(old));
    await switched.act('accept');
    assert.deepEqual(await remainingWith(parts, 'reassigned', await switched.patch()), [0, 5, 0, 0]);
  });
}

/** 失敗した段と、そのとき比べた値を合わせて示す。 */
async function step(report: Parts['report'], name: string, work: () => Promise<void>): Promise<void> {
  report(`== ${name}`);
  try {
    await work();
  } catch (error) {
    throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/** 合計は、失敗と不採用を含む全試行から求める。不明な試行があれば、件数で示す。 */
function confirmTotal({ cost }: Detail, rows: readonly Row[]): void {
  const known = rows.flatMap(({ micro }) => micro ?? []);
  assert.deepEqual(
    [cost?.attempts, cost?.unknown, cost?.partial, Math.round((cost?.usd ?? 0) * 1_000_000)],
    [rows.length, rows.length - known.length, 0, known.reduce((sum, micro) => sum + micro, 0)],
  );
}

/** 別のクローンにパッチを当て、代表的な在庫と出庫数で計算する。返答の文は根拠にしない。 */
async function remainingWith({ dir, repo }: Parts, name: string, patch: string): Promise<number[]> {
  const clone = path.join(dir, name);
  const file = `${clone}.patch`;
  await writeFile(file, patch);
  await execute('git', ['clone', '-q', '--template=', '--no-local', '--branch', 'main', repo, clone]);
  await execute('git', ['-C', clone, 'apply', file]);
  const { stdout } = await execute('git', ['-C', clone, 'status', '--porcelain']);
  assert.equal(stdout, ' M src/stock.mjs\n', '対象外のファイルが変わりました');
  const source = pathToFileURL(path.join(clone, 'src/stock.mjs')).href;
  const { remaining } = (await import(source)) as { remaining: (current: number, count: number) => number };
  return [remaining(2, 5), remaining(9, 4), remaining(-1, 0), remaining(-1, 2)];
}
