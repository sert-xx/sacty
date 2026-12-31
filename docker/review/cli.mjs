import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { published, reviewPR } from './github.mjs';
import { clean, defaults, render, review } from './review.mjs';
import { skills } from './viewpoints.mjs';

const help = [
  'Sacty v2 観点別レビュー（試験版・助言のみ）',
  '  --skills DIR  同梱の資料の代わりに使う、review-dispatch と review-execution があるディレクトリ',
  '  --pr URL [--issue NUMBER] [--include PATH ...] [--kind code|user-doc]',
  '  --published  Sacty v2 の -json publish または -json show の出力を標準入力から読みます。',
  '    PR 方式の依頼では、発行した先端と PR を照合し、同じ先端の CI の状態も示します。',
  '  --feedback  --published の依頼で、公開前の人の指摘・回答も送ります。省略時に指摘があれば、送信前に止まります。',
  '    内容は端末だけに表示します。CI や標準エラーの転送先には、件数と次の操作だけを出します。',
  '    過去の成果を参照した依頼は、点検に由来するか判別できないことがあります。先に省略して確かめてください。',
  '  --also-issue NUMBER  同じリポジトリの別の依頼も対象に含めます。繰り返し指定できます。',
  '  --rule PATH  PR の基準コミットから規約を読みます。繰り返し指定できます。',
  '  PR・公開タスクを省略した場合は標準入力から JSON の kind, request, diff, sources を読みます。',
  '  --views C-1,C-6,X-1  使用する観点を指定します。省略時は対象別の試験セット。',
  '    同梱は C-1〜C-18（コード）、U-1〜U-6（利用者向け文書）、X-1〜X-3（横断）です。',
  '  --parallel N  並行セッション数。既定は2です。',
  '  --independent  他の指摘を見ずに独立して1回読み、反例も同じ選別にかけます。',
  '  --json  記録用 JSON を出力します。--summary で記録を標準入力から再表示できます。',
].join('\n');

const controller = new AbortController();
async function main() {
  const string = { type: 'string' },
    flag = { type: 'boolean' };
  const { values: v } = parseArgs({
    options: {
      help: flag,
      skills: string,
      pr: string,
      published: flag,
      feedback: flag,
      rule: { ...string, multiple: true },
      issue: string,
      'also-issue': { ...string, multiple: true },
      include: { ...string, multiple: true },
      kind: string,
      views: string,
      parallel: string,
      independent: flag,
      json: flag,
      summary: flag,
    },
  });
  if (v.help) return console.log(help);
  if (v.summary) {
    const report = JSON.parse(readFileSync(0, 'utf8'));
    if (report.version !== 1 || !['advisory', 'partial', 'incomplete'].includes(report.state))
      throw new Error('invalid_report');
    console.log(render(report, { saved: true }));
    if (report.state === 'incomplete') process.exitCode = 2;
    return;
  }
  const local = v.pr === undefined && !v.published;
  if (
    v.skills === '' ||
    (v.feedback && !v.published) ||
    (v.published && (v.pr !== undefined || v.issue !== undefined)) ||
    (local && (v.issue !== undefined || v['also-issue'] || v.include || v.rule || v.kind !== undefined))
  )
    throw new Error('invalid_arguments');
  const data = v.pr === undefined ? JSON.parse(readFileSync(0, 'utf8')) : null;
  const snapshot = local ? data : null;
  const kind = snapshot?.kind ?? v.kind ?? 'code';
  if (!Object.hasOwn(defaults, kind)) throw new Error('invalid_kind');
  const pack = skills(v.skills, v.views?.split(',') ?? defaults[kind]);
  const parallel = Number(v.parallel ?? 2);
  // Until stdin and the local skill files are read, keep the default signal behavior.
  for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => controller.abort(name));
  const signal = controller.signal;
  const result = local
    ? await review({ snapshot, parallel, pack, independent: v.independent, signal })
    : await reviewPR({
        ...(v.published ? published(data, { feedback: v.feedback }) : { url: v.pr, issue: v.issue }),
        include: v.include,
        alsoIssues: v['also-issue'],
        rule: v.rule,
        independent: v.independent,
        kind,
        parallel,
        pack,
        signal,
      });
  signal.throwIfAborted();
  console.log(v.json ? JSON.stringify(result) : render(result));
  if (result.state === 'incomplete') process.exitCode = 2;
}
main().catch((e) => {
  if (controller.signal.aborted) {
    console.error('観点別レビューを中断しました。');
    process.exitCode = controller.signal.reason === 'SIGINT' ? 130 : 143;
    return;
  }
  const message = /^[a-z_]+$/.test(e.message) ? e.message : 'input_or_provider_error';
  console.error('観点別レビューを実行できません。' + message + '（--help で入力を確認できます）');
  // Some CI services attach a terminal to stderr and still keep it in a log.
  // CI counts as soon as it is set, even to an empty value.
  const attended = process.stderr.isTTY && process.env.CI === undefined;
  const notice = (attended && e.preview) || e.notice;
  if (notice) console.error(notice.map(clean).join('\n'));
  process.exitCode = 2;
});
