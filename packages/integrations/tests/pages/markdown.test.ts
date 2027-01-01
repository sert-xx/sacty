import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Page } from '@sacty/contracts/policy';

import { renderMarkdown, sameMarkdown } from '../../src/pages/markdown.js';

const document: Page = {
  title: '案内',
  intro: '"A": 10:30',
  sections: [
    {
      heading: '注意 {color="red"}',
      paragraphs: [
        '<script> & "本文"',
        '![](https://example.com)',
        '# heading',
        '1. item',
        ':joy:',
        '- [x]',
        '課題 #12',
      ],
    },
  ],
};
const rendered = renderMarkdown(document, 'edition');

test('text never becomes markup', () => {
  assert.equal(
    rendered,
    [
      '"A"\\: 10\\:30',
      '## 注意 \\{color="red"\\}',
      '\\<script\\> \\& "本文"',
      '!\\[\\](https\\://example.com)',
      '\\# heading',
      '1\\. item',
      '\\:joy\\:',
      '\\- \\[x\\]',
      '課題 \\#12',
      '資料版 edition',
    ].join('\n\n'),
  );
});

test('another spelling of harmless punctuation is the same page', () => {
  assert.ok(sameMarkdown(rendered, rendered));
  assert.ok(sameMarkdown(`${rendered.replace('"A"\\: 10\\:30', '"A": 10:30')}\n`, rendered));
  assert.ok(sameMarkdown(rendered.replaceAll('\n', '\r\n'), rendered));
  assert.ok(sameMarkdown(rendered.replace('課題 \\#12', '課題 #12'), rendered));
});

test('a difference that could be markup is another page', () => {
  for (const [from, to] of [
    ['\\# heading', '# heading'],
    ['\\:joy\\:', ':joy:'],
    ['\\{', '{'],
    ['!\\[\\]', '![]'],
    ['https\\://', 'https://'],
    ['## ', '# '],
    ['1\\. item', '1. item'],
    ['資料版 edition', '資料版 other'],
  ] as const) {
    const changed = rendered.replace(from, to);
    assert.notEqual(changed, rendered);
    assert.ok(!sameMarkdown(changed, rendered), to);
  }
  assert.ok(!sameMarkdown(`${rendered}\n\n[link](x)`, rendered));
  assert.ok(!sameMarkdown('', rendered));
});
