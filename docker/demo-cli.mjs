#!/usr/bin/env node
// Synthetic agent for the bundled example only. Never use for project work.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';

const prompt = readFileSync(0, 'utf8');
const schema = JSON.parse(prompt.split('\n返答の形式\n').at(-1));
const input = JSON.parse(prompt.split('\n依頼と検証のデータ\n').at(-1).split('\n')[0]);
const isCodex = process.argv.includes('exec');
const file = 'src/stock.mjs';
const old = 'return current - count;';
const fix = 'return Math.max(0, current - count);';
const keepNegative = 'return current < 0 ? current - count : Math.max(0, current - count);';
// An explicit page, epic or plan has no answer field.
const consulting = schema.properties.evidence?.type === 'array';
// Neither a consultation nor the choice of an environment has a workspace.
const detached = consulting || input.options !== undefined;
const source = detached ? '' : readFileSync(file, 'utf8');
if (!detached && !source.includes('export function remaining(')) process.exit(65);
const question = '元の在庫が負の場合も、表示は 0 を下限にしますか？';
const reply = input.answers?.findLast((a) => a.question?.startsWith(question))?.answer.trim() || '';
const askAboutStock = input.title.includes('負の在庫');
const keep = askAboutStock && reply.startsWith('いいえ');
const kept = source.includes(keepNegative);
const reasons = {
  acceptance: '在庫が 2 で出庫が 5 の場合は 0、在庫が 9 で出庫が 4 の場合は 5 を返します。',
  scope: '差分は残数を返す式の 1 行だけです。入庫や発注の処理には触れていません。',
  maintenance: kept
    ? '元の在庫が −1、出庫数が 0 なら、従来どおり −1 を表示します。'
    : '引数と戻り値の型は同じです。元の在庫が負の場合にも表示が変わります。',
};

/** The text frozen for the lookup, by the name of its source. The settings of the CLI name the file, if any. */
function suppliedSources() {
  const [, index] = /"([^"\n]+\/sources\.json)"/.exec(process.argv.join('\n')) ?? [];
  return index === undefined ? {} : JSON.parse(readFileSync(index, 'utf8'));
}

/** Undefined unless the supplied source really holds the quote. */
function cite(sources, source, quote, fact) {
  const line = (sources[source] ?? '').split('\n').findIndex((text) => text.includes(quote)) + 1;
  return line > 0 ? { source, line, quote, fact } : undefined;
}

/** What the fixed stock example rests on. Empty if any of it is missing in the material of this request. */
function stockBasis() {
  const measured = '現在の計算は −3 個を返します。';
  const [reference] = input.references ?? [];
  if (reference?.text.includes(measured) && !reference.withheld) {
    const fact = '在庫より多く出庫した場合の表示に差があります。';
    return [{ source: '@1', line: 0, quote: measured, fact }];
  }
  const sources = suppliedSources();
  const expected = 'assert.equal(remaining(2, 5), 0);';
  const citations = [
    cite(sources, file, old, '出庫数をそのまま差し引いています。'),
    cite(sources, 'test/stock.test.mjs', expected, '出庫超過のテストで期待する残数は 0 個です。'),
  ];
  return citations.every(Boolean) ? citations : [];
}

// Opt-in example for a proposal before the user has picked the stock project.
const awaitingTarget = input.target_pending && input.title === '出庫超過時の残数を0にする';
// Offline fixture for the task form. Only the worker and its proxy can reach this loopback server.
async function exerciseService() {
  const changed = new Set();
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer synthetic-ticket') {
      res.writeHead(403);
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/wiki/search?q=stock') {
      res.end('[1,2]');
      return;
    }
    if (req.method === 'PUT') changed.add(req.url);
    res.end(JSON.stringify({ updated: changed.has(req.url) }));
  });
  server.listen(18483, '127.0.0.1');
  await once(server, 'listening');
  try {
    const call = async (method, path, body) => {
      const cli = spawn('/usr/local/bin/sacty-runtime', ['api', 'sample-wiki', method, path]);
      let text = '';
      cli.stdout.on('data', (chunk) => {
        text += chunk;
      });
      cli.stdin.end(body);
      if ((await once(cli, 'close'))[0] !== 0) throw new Error('fixture request failed');
      const result = JSON.parse(text);
      if (result.status !== 200) throw new Error('unexpected status');
      return JSON.parse(result.text);
    };
    for (const id of await call('GET', '/search?q=stock')) {
      const path = '/pages/' + id;
      if ((await call('GET', path)).updated) throw new Error('already changed');
      await call('PUT', path, '{"updated":true}');
      if (!(await call('GET', path)).updated) throw new Error('not changed');
    }
    if (changed.size !== 2) throw new Error('incomplete');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

let answer;
if (consulting && input.mode !== 'plan' && !awaitingTarget) {
  // Fixed stock examples exercise the delivery contract without an account.
  // The production CLI uses the orchestrator, not this example mapping.
  const basis = stockBasis();
  // Another project gets no result of the example, only the statement that there is none.
  const known = basis.length > 0;
  const mode = input.mode === 'ask' ? (known && input.references?.length ? 'epic' : 'research') : input.mode;
  const planning = known && (mode === 'epic' || mode === 'research-epic');
  const compared = planning
    ? '出庫時の表示について、対象者と確認方法を含めた改善案をまとめました。'
    : '残数の計算と既存テストの期待を比較しました。';
  const finding = known
    ? '在庫 2 個から 5 個出庫すると、現在の計算は −3 個を返します。既存のテストは 0 個を期待しています。'
    : '合成デモのため、この依頼には答えられません。答えられるのは、同梱の在庫サンプルの残数だけです。';
  answer = {
    reason: known ? compared : '合成デモの回答に使う在庫サンプルが、渡された資料にありません。',
    answer: mode === 'epic' ? '' : finding,
    evidence: basis.map((citation) => ({
      ...citation,
      criterion: planning && citation.source !== file ? 1 : 0,
    })),
    assumptions: [],
    unknowns: [
      known
        ? '元の在庫が負の場合の表示は未確認です。'
        : '依頼の内容は調べていません。確認するには、AI を使う設定で依頼してください。',
    ],
    // An answer can say that it found nothing. A plan or a page cannot, so its absence is reported.
    unmet:
      known || mode === 'research'
        ? []
        : [
            {
              feature: '合成デモの在庫サンプル',
              reason: '合成デモは、同梱の在庫サンプルからだけ企画や案内を作れます。',
              done: '',
              remaining: '在庫サンプルを対象にするか、AI を使う設定で依頼してください。',
            },
          ],
    epic: planning
      ? {
          title: '出庫可能な在庫数を正しく伝える',
          audience: '出庫を担当する倉庫スタッフ',
          problem: '在庫が足りない場合に負の残数が表示されます。',
          outcome: '画面で出庫可能な残数を判断できます。',
          measure: '出庫超過時に負の数が表示された件数を確認します。',
          acceptance: [
            '出庫数が在庫を超えても、表示は 0 個までとする。',
            '在庫が足りている場合は正しい残数を表示する。',
          ],
          excludes: ['発注や入庫の仕組みは変更しません。'],
        }
      : null,
    proposal: null,
    page: null,
    inspect: false,
    use_inspection: '',
  };
  if (
    mode === 'research' &&
    input.title.startsWith('再発防止の知識案') &&
    input.request &&
    input.references?.length
  ) {
    answer.answer =
      '在庫の境界では出庫数と表示の組み合わせを確認します。出庫が在庫数を下回る場合、同数の場合、上回る場合を試します。';
    answer.evidence = [
      {
        source: '@request',
        line: 2,
        quote: input.request.split('\n')[0],
        criterion: 0,
        fact: '選択した判断で在庫表示を確認しました。',
      },
    ];
  }
  if (
    process.env.SACTY_API_SESSION &&
    prompt.includes('出庫の手順書を検索して、該当する全ページの在庫表示を修正してください。')
  ) {
    await exerciseService();
    answer.answer = '出庫の手順書を2件更新し、再取得しました。';
    answer.reason = '合成サービスから更新結果を読み取りました。';
  }
  if (mode === 'page' && known) {
    answer.answer = '';
    answer.reason = '倉庫の担当者が残数を確認するための案内を下書きしました。';
    answer.page = {
      title: '出庫後の残数を確認する',
      intro: '在庫数から出庫数を差し引いた値が、残数として表示されます。',
      sections: [
        {
          heading: '出庫数が在庫を超えたとき',
          paragraphs: ['在庫が 2 個で 5 個出庫すると、残数は −3 個です。'],
        },
      ],
    };
    if (input.answers?.length)
      answer.page.sections[0].paragraphs.push('在庫と出庫数が同じとき、残数は 0 個です。');
  }
} else if (input.options) {
  answer = {
    name: input.options[0].name,
    reason: '合成デモのため、先頭の候補を選びました。',
    ...(input.places && { places: [input.places[0].path] }),
  };
} else if (schema.properties.goal || consulting) {
  answer = {
    goal: '出庫数が在庫を超えても、残数を負の値で表示しない。',
    criteria: input.criteria?.length
      ? input.criteria
      : ['在庫より多く出庫した場合は 0 を返す', '在庫の範囲内では差し引いた数を返す'],
    approach: awaitingTarget
      ? ['対象の決定後に残数の表示処理を調べる']
      : ['残数の下限を 0 にする', '在庫不足・同数・通常出庫のテストを実行する'],
    excludes: ['入庫や注文の処理は変更しない'],
    parallel: false,
    question:
      !input.criteria?.length && !/[0０]|ゼロ/.test(input.title + input.request)
        ? '在庫より多く出庫したときは 0 と表示してよいですか？'
        : '',
  };
  if (consulting)
    answer = {
      reason: awaitingTarget
        ? '作業対象を選ぶ前のため、コードは未確認です。'
        : '在庫表示の修正として着手前に方針を確認します。',
      answer: '',
      epic: null,
      evidence: (input.references || []).flatMap((ref, i) => {
        if (ref.withheld) return [];
        const quote = [
          '現在の計算は −3 個を返します。',
          '在庫を超える出庫では残数を 0 とし、通常の計算は維持しました。',
        ].find((s) => ref.text.includes(s));
        return quote
          ? [
              {
                source: '@' + (i + 1),
                quote,
                line: 0,
                criterion: 1,
                fact: quote.startsWith('現在')
                  ? '現状では負の値を返します。'
                  : '下限を 0 とした試作で通常の計算も保ちました。',
              },
            ]
          : [];
      }),
      assumptions: [],
      unknowns: [],
      proposal: answer,
      page: null,
      inspect: false,
      use_inspection: '',
    };
} else if (schema.properties.groups) {
  answer = {
    reason: '下限と既存の計算を同じ箇所で確認します。',
    groups: [['現在の条件を満たすように残数の計算を調整する']],
  };
} else if (schema.properties.probe_input) {
  answer = { summary: '合成デモでは、実測する操作を提案しません。', probe_input: '' };
} else if (schema.properties.signals) {
  const note = {
    file,
    line: 3,
    fact: '在庫が −1、出庫数が 0 のときも表示が 0 になります。',
    impact: '負の残数を表示していた利用者には値が変わります。',
    uncertainty: '表示に負の在庫を使うかは未確認です。',
  };
  answer = { summary: reasons[input.lens], signals: input.lens === 'maintenance' && !kept ? [note] : [] };
} else if (schema.properties.responses) {
  const decide = (verdict, action, use, reason) => {
    const responses = input.reports.maintenance.signals['maintenance-1']
      ? [{ ref: 'maintenance-1', use, reason }]
      : [];
    const corrections =
      verdict === 'change'
        ? [
            {
              refs: responses.map((r) => r.ref),
              basis: 'explicit',
              source: reply,
              example: '在庫がすでに負の場合も残数が0になる。',
              expected: '元の在庫が負のときの計算を維持する。',
            },
          ]
        : [];
    return { verdict, action, responses, corrections };
  };
  if (askAboutStock && !keep && !reply.startsWith('はい')) {
    answer = decide(
      'unsure',
      question + '（はい＝0を下限にする、いいえ＝元の計算を保つ）',
      'ask',
      '元の在庫が負のときの表示について確認します。',
    );
  } else if (keep && !kept) {
    answer = decide(
      'change',
      '元の在庫が負なら、これまでどおり在庫から出庫数を引いてください。',
      'fix',
      '負の在庫は元の計算を維持するとの回答です。',
    );
  } else if (
    source.includes(keep ? keepNegative : fix) &&
    input.evidence?.length &&
    input.evidence.every((c) => c.exit === 0)
  ) {
    answer = decide(
      'pass',
      kept
        ? '出庫超過は 0 と表示し、もともと負の在庫は従来の計算を保ちます。'
        : '出庫数が在庫を超える場合は 0 を返し、通常の計算は変わりません。',
      'dismiss',
      '出庫数 0 も在庫 −1 を超えるため、表示を 0 にする条件に含まれます。',
    );
  } else {
    answer = decide('unsure', '残数を計算する変更が見つかりません。', 'ask', '変更を確認できません。');
  }
} else if (schema.properties.verdict) {
  answer =
    source.includes(fix) && input.evidence?.length && input.evidence.every((check) => check.exit === 0)
      ? {
          verdict: 'pass',
          summary: reasons[input.lens],
          findings: [],
        }
      : { verdict: 'unsure', summary: '残数を計算する変更が見つかりません。', findings: [] };
} else if (input.can_report_dependency && input.title === '着手前の在庫確認') {
  answer = {
    summary: '表示の下限を確認します。',
    question: '下限を <b>0</b> にすると超過分は見えなくなります。下限はいくつにしますか？',
    dependency: '',
  };
} else {
  writeFileSync(file, source.replace(keep ? fix : old, keep ? keepNegative : fix));
  answer = {
    dependency: '',
    question: '',
    summary: keep
      ? '元の在庫が負のときだけ、これまでの残数計算を保つようにしました。'
      : '在庫を超える出庫では残数を 0 とし、通常の計算は維持しました。',
  };
}
if (consulting) answer = Object.fromEntries(schema.required.map((key) => [key, answer[key]]));
if (isCodex) {
  writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1], JSON.stringify(answer));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 0 } }));
} else {
  console.log(
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: answer }),
  );
}
