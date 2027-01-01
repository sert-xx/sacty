import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseConfig } from '../src/load.js';

const rule = '{command: [node, --test], title: 検査, scope: 在庫, impact: 誤表示}';
const page = '{provider: confluence, title: 手順, parent: "1", space: "2", mock_url: http://127.0.0.1:8080}';
const valid = `version: 1
git_access:
  features:
    app:
      url: https://git.example.org/team/context.git
      profiles:
        stock:
          repository: https://git.example.org/team/app.git
          inspections: [${rule}]
          comparison: {command: [/opt/probe], input: 在庫の操作}
      pages:
        guide: ${page}
`;

test('operator grants validate commands, repository identities and destinations at load', () => {
  const load = (value: string) => parseConfig(value, '/example').git_access?.features?.app;
  assert.equal(load(valid)?.profiles?.stock.inspections?.[0].title, '検査');
  for (const text of [
    valid.replace('https://git.example.org', 'https://user@example.org'),
    valid.replace('https://git.example.org/team/app.git', 'local'),
    valid.replace('[/opt/probe]', '[probe]'),
    valid.replace('node, --test', ''),
    valid.replace('scope: 在庫', 'scope: ""'),
    valid.replace(rule, `${rule}, ${rule}`),
    valid.replace('127.0.0.1', 'example.org'),
    valid + `        other: ${page}\n`,
    valid.replace('stock:', 'stock: {missing: true}\n        next:'),
  ])
    assert.throws(() => load(text));
});
