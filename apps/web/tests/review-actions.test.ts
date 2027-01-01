import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewPanel } from '@/features/reviews/panel';
import type { ReviewProps } from '@/features/reviews/actions';
import { setLanguage } from '@/lib/locale';

const address = {
  github: 'team/shop',
  number: 4,
  url: 'https://github.com/team/shop/pull/4',
  base: 'a'.repeat(40),
  head: 'b'.repeat(40),
  branch: 'main',
  ref: 'feature',
  open: true,
  writable: true,
  fork: false,
};
const record = {
  ...address,
  ci: 'success',
  summary: 'Review',
  observations: [],
  omissions: [],
  findings: [
    { id: 'a', path: 'code.ts', line: 1, quote: 'x', fact: 'Wrong total', impact: 'Overcharge', state: 'open' },
  ],
};
function panel(fields: object, lang: 'ja' | 'en' = 'en') {
  setLanguage(lang);
  try {
    const props = { detail: { task: { id: '1', revision: 2, state: 'delivered', ...fields } } } as ReviewProps;
    return renderToStaticMarkup(createElement(ReviewPanel, props));
  } finally {
    setLanguage('ja');
  }
}
function review(fields: object, lang?: 'ja' | 'en') {
  return panel({ external_review: { rounds: [{ ...record, ...fields }] } }, lang);
}
test('a fork can be read but not repaired and an old result cannot be submitted', () => {
  const fork = review({ fork: true });
  assert.match(fork, /diff only/);
  assert.match(fork, /Wrong total/);
  assert.doesNotMatch(fork, /Request selected fixes|Request a patch/);
  assert.match(review({}), /Request selected fixes/);
  assert.match(review({ writable: false }), /Request a patch/);
  assert.match(review({ findings: [] }, 'ja'), /GitHub に投稿/);
  assert.doesNotMatch(review({ stale: true, findings: [] }), /Post to GitHub/);
  const pending = review({ publication: { status: 'pending' } });
  assert.match(pending, /Check publication/);
  assert.doesNotMatch(pending, /Post to GitHub|Request selected fixes|Check updates and review again/);
});
test('the person inspects the exact patch before an append and an unknown result only offers a read', () => {
  const ready = { state: 'ready', candidate: { digest: 'version' } };
  const direct = panel({ ...ready, repair_pull: address });
  assert.match(direct, /Inspect the proposed commit/);
  assert.doesNotMatch(direct, /Commit to this PR/);
  const pending = panel({ ...ready, repair_pull: { ...address, confirmed: { at: 2 } } });
  assert.match(pending, /Check for the commit/);
  assert.match(pending, /Switch to patch delivery/);
  assert.doesNotMatch(pending, /Inspect the proposed commit|Commit to this PR/);
  const done = panel({ repair_pull: { ...address, resolution: 'fixed' } }, 'ja');
  assert.match(done, /マージは作者が判断/);
  assert.doesNotMatch(done, /同じ PR に追記/);
});
