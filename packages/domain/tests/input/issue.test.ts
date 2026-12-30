import assert from 'node:assert/strict';
import { test } from 'node:test';

import { issueCriteria } from '../../src/input.js';

test('one plain list below the heading states the criteria', () => {
  const cases: [string, string[]][] = [
    ['## 受け入れ条件\n- [ ] A\n- B\n## 参考\n- C', ['A', 'B']],
    ['## 受け入れ条件\n\n- [x] A\n\n- B', ['A', 'B']],
    [
      '## Acceptance criteria\r\n* [ ] 空なら `0`\r\n* [X] **通常**\r\n## Notes\r\n- note',
      ['空なら `0`', '**通常**'],
    ],
    ['###  ACCEPTANCE Criteria ##\n+ A\n + B', ['A', 'B']],
    ['受入条件\n---\n- A\n\n参考\n===\n- B', ['A']],
    ['## 受入条件\n- A\n# 参考', ['A']],
    ['背景\n\n1. 手順\n   - 詳細\n\n## 受入条件\n- [-] A', ['[-] A']],
    ['<details><summary>記録</summary>\n\n本文\n</details>\n\n## 受入条件\n- A', ['A']],
    ['## 参考\n-\n\n## 受入条件\n- A', ['A']],
  ];
  for (const [body, expected] of cases) assert.deepEqual(issueCriteria(body), expected, body);
});

test('an example, a quotation or a comment states nothing', () => {
  const hidden = '## 受入条件\n- 例';
  for (const body of [
    `\`\`\`md\n${hidden}\n\`\`\``,
    `~~~~\n${hidden}\n~~~\n~~~~`,
    `\`\`\`\n${hidden}`,
    '> ## 受入条件\n> - 例',
    '> 引用\n受入条件\n---\n- 例',
    '    ## 受入条件\n    - 例',
    '\t## 受入条件\n\t- 例',
    `<!--\n${hidden}\n\n## 参考\n-->`,
    `<pre>\n\n${hidden}\n</pre>`,
    `<div>\n${hidden}`,
    '1. 手順\n\n   ## 受入条件\n   - 例',
    '- 項目\n\n  ## 受入条件\n  - 例',
    '- 項目\n続き\n受入条件\n---\n- 例',
  ]) {
    assert.deepEqual(issueCriteria(body), [], body);
  }
  const example = `\`\`\`md\n${hidden}\n\`\`\`\n<!-- 記入欄 -->\n## 受入条件\n- 条件`;
  assert.deepEqual(issueCriteria(example), ['条件']);
});

test('any doubt about the section leaves the criteria to a proposal', () => {
  for (const body of [
    '',
    '## Other\n- [x] A',
    '##受入条件\n- A',
    '## 受入条件',
    '## 受入条件\n1. 番号付き',
    '## 受入条件\n前置き\n- A',
    '## 受入条件\n- A\n続き',
    '## 受入条件\n- A\n\n例外もある',
    '## 受入条件\n- A\n\n  続き',
    '## 受入条件\n- A\n  - 詳細',
    '## 受入条件\n- - A',
    '## 受入条件\n- # A',
    '## 受入条件\n-     コード',
    '## 受入条件\n- A\n* B',
    '## 受入条件\n- A\n---',
    '## 受入条件\n- A\n### 例外\n- B',
    '## 受入条件\n- A\n## 参考\n## 受け入れ条件\n- B',
    '## 受入条件\n- A\n\n参考\n---\n<b>注</b>\n## 受け入れ条件\n- B',
    '## 受入条件\n- <!-- 後で書く -->',
    '## 受入条件\n- A <!-- 未定 -->',
    '## 受入条件\n- [ ]',
    '## 受入条件\n-',
    '## 受入条件\n- A\n- [x] A',
    '## 受入条件\n- A\n- B\n- C\n- D\n- E\n- F',
    `## 受入条件\n- ${'長'.repeat(141)}`,
    `## 受入条件\n- A\n## 参考\n${'x'.repeat(16_001)}`,
  ]) {
    assert.deepEqual(issueCriteria(body), [], body.slice(0, 80));
  }
});

test('a hostile text is read without exhausting the stack', () => {
  for (const unit of ['- ', '> ', '* ', '`', '<a ', '# ', '1. ', '\n-']) {
    const body = `${unit.repeat(Math.floor(15_000 / unit.length))}x`;
    assert.deepEqual(issueCriteria(body), [], JSON.stringify(unit));
  }
});
