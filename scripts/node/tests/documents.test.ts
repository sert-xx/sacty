import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findForbidden } from '../../release/contents.js';
import { boldNames, documents, headingsOf, imagesOf, linksOf } from './documents.js';

test('日英の新しい入口を検査の対象に含め、作業用の資料は含めない', () => {
  for (const name of [
    'docs/README.md',
    'docs/spec/README.md',
    'docs/spec/README.en.md',
    'docs/user/README.md',
    'docs/user/README.en.md',
  ]) {
    assert.ok(documents.includes(name), name);
  }
  assert.deepEqual(findForbidden(documents), []);
});

test('リンクと図版を、題名を付けた書き方と HTML でも取り出す', () => {
  const text = [
    '[手順](guide.md#始める)と ![一覧](images/list.png "依頼の一覧")',
    '<a href="settings.md"><img width="640" src="images/form.png" alt="依頼の欄"></a>',
    '<source srcset="images/dark.png" media="(prefers-color-scheme: dark)">',
  ].join('\n');
  assert.deepEqual(linksOf(text), [
    'guide.md#始める',
    'images/list.png',
    'settings.md',
    'images/form.png',
    'images/dark.png',
  ]);
  assert.deepEqual(imagesOf(text), [
    { alt: '一覧', file: 'images/list.png' },
    { alt: '依頼の欄', file: 'images/form.png' },
  ]);
  assert.deepEqual(imagesOf('![](a.png)<img src="b.png">'), [
    { alt: '', file: 'a.png' },
    { alt: '', file: 'b.png' },
  ]);
});

test('見出しにはコードの中の行を、名称には文にした太字を含めない', () => {
  const text = '# 題名\n\n```yaml\n# 設定\na: 1\n```\n\n   ```sh\n# 手順\n   ```\n\n## 次\n';
  assert.deepEqual(headingsOf(text), ['# 題名', '## 次']);
  assert.deepEqual(boldNames('**依頼する** を押します。**自動では送りません。** **Not sent.** **View diff**'), [
    '依頼する',
    'View diff',
  ]);
});
