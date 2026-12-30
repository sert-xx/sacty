import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Page } from '@sacty/contracts/policy';

import { renderStorage, sameStorage } from '../../src/pages/storage.js';

const document: Page = {
  title: '案内',
  intro: '"入庫" & 出庫',
  sections: [{ heading: '注意', paragraphs: ['<script>', '&hellip;'] }],
};
const rendered = renderStorage(document, 'edition');

test('text never becomes markup', () => {
  assert.equal(
    rendered,
    '<p>"入庫" &amp; 出庫</p><h2>注意</h2><p>&lt;script&gt;</p><p>&amp;hellip;</p><p>資料版 edition</p>',
  );
});

test('another spelling of the same characters is the same page', () => {
  assert.ok(sameStorage(rendered, rendered));
  const respelled = rendered.replaceAll('"', '&quot;').replace('入', '&#20837;').replace('出', '&#x51FA;');
  assert.ok(sameStorage(respelled.replaceAll('><', '>\n<'), rendered));
  assert.ok(sameStorage('<p>&hellip;&uuml;&nbsp;&rarr;&diams;&apos;</p>', "<p>…ü\u00a0→♦'</p>"));
});

test('any other content is another page', () => {
  for (const changed of [
    '',
    `${rendered}<p></p>`,
    `${rendered}<p>`,
    `${rendered}text`,
    `<!-- x -->${rendered}`,
    rendered.replace('<h2>', '<h2 color="red">'),
    rendered.replace('<h2>', '<h1>').replace('</h2>', '</h1>'),
    rendered.replace('&lt;script&gt;', '<a>script</a>'),
    rendered.replace('&amp;hellip;', '&hellip;'),
    rendered.replace('&amp; ', '& '),
    rendered.replace('&amp; ', '&other; '),
    rendered.replace('&amp; ', '&#9999999; '),
    rendered.replace('edition', 'other'),
  ]) {
    assert.ok(!sameStorage(changed, rendered), changed);
  }
});
