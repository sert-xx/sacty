#!/usr/bin/env node
// The synthetic agent of the demo, which never proposes an operation to measure.
// This one does, and it asks a person about the result before it passes.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const prompt = readFileSync(0, 'utf8');
const { properties } = JSON.parse(prompt.split('\n返答の形式\n').at(-1));
const input = JSON.parse(prompt.split('\n依頼と検証のデータ\n').at(-1).split('\n')[0]);

function decide({ answers = [], reports }) {
  // Without both readings there is nothing to ask about.
  const { fact } = reports.comparison.signals['comparison-1'];
  if (!fact.endsWith('原版 {"qty":-1} ／ 候補 {"qty":0}')) process.exit(65);
  const answered = answers.some(({ answer }) => answer === '含めません');
  const refs = Object.values(reports).flatMap(({ signals }) => Object.keys(signals));
  return {
    verdict: answered ? 'pass' : 'unsure',
    action: answered ? '回答と実測の結果を照合しました。' : '未入荷の商品も含めますか？',
    corrections: [],
    responses: refs.map((ref) => ({
      ref,
      use: answered ? 'dismiss' : 'ask',
      reason: '出庫後の残数と従来の使い方を確認しました。',
    })),
    ...(properties.repair_from && { repair_from: 'current', reconsider: '', watch: [] }),
  };
}

let answer;
if (properties.probe_input) {
  answer = { summary: '在庫を1個だけ超える出庫の残数を比べます。', probe_input: '{"qty": 2}' };
} else if (properties.responses) {
  answer = decide(input);
}

if (answer === undefined) {
  const demo = spawnSync('/usr/local/bin/codex', args, {
    input: prompt,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  process.exitCode = demo.status ?? 1;
} else {
  writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(answer));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 0 } }));
}
