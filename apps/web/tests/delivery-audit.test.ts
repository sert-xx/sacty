import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '@/lib/locale';
import type { Task } from '@/lib/types';
import type { AuditView } from '@sacty/contracts/audit';
import { traces, headline, studyNote, followUp, pending } from '@/features/audit/model';
import { seedDraft } from '@/features/create/unfinished';

afterEach(() => setLanguage('ja'));
const receipt: AuditView = { revision: 4, current: true, task: 't', delivery: { revision: 90, version: 'v' } };
const checked = { ...receipt, scan: { at: 2, findings: [], evidence: [], gaps: [] } };
const link = { task: 't', ref: 'decision-1' };
const report = { ...link, at: 4, by: { id: 'u', name: '林', source: 'local' }, note: '条件 A で再現します。' };
test('the audit never calls a pending check, a missing record or a stale report clean', () => {
  for (const lang of ['ja', 'en'] as const) {
    setLanguage(lang);
    const distinct = new Set([
      headline(receipt),
      headline(checked),
      headline({ ...checked, scan: { ...checked.scan, gaps: [{ task: 't', code: 'missing_evidence' }] } }),
      headline({ ...checked, reports: [report] }),
    ]);
    assert.equal(distinct.size, 4);
    assert.equal(pending(checked), false);
    assert.equal(pending(receipt), true);
    assert.equal(pending({ ...checked, advice: { state: 'releasing', at: 1, attempt: 1 } }), true);
  }
});
test('a link is local to a member, a follow-up is an editable draft, and an unrelated action never inherits it', () => {
  const owner = { input: { title: '在庫の計算', project: 'store', target: 'api' } } as Task;
  const record: AuditView = {
    ...checked,
    reports: [report],
    scan: {
      ...checked.scan,
      evidence: [link, { ...link, task: 'b' }],
      findings: [{ ...link, code: 'unchecked' }],
    },
  };
  assert.equal(traces(record).length, 2);
  assert.equal(studyNote({ ...record, reports: [{ ...report, note: 'x'.repeat(980) }] }).length, 480);
  const follow = followUp(owner, record);
  const seed = { mode: '' as const, refs: [], project: '', follow };
  const draft = seedDraft(seed);
  assert.deepEqual([draft.project, draft.target, draft.refs], ['store', 'api', []]);
  assert.match(draft.request, /t@90/);
  assert.match(draft.request, /decision-1/);
  assert.ok(draft.request.includes(report.note));
  assert.notEqual(follow.source, followUp(owner, { ...record, revision: 5 }).source);
  assert.equal(followUp({ ...owner, bundle: {} as Task['bundle'] }, record).target, undefined);
  const fromOutput = seedDraft({ ...seed, refs: ['other@7'] });
  assert.notEqual(fromOutput.request, draft.request);
  assert.equal(fromOutput.project, '');
});

test('a report on the same check retains the original timing marker', () => {
  const item = { task: 't', ref: 'check-3-1', prior_check: true as const };
  assert.deepEqual(
    traces({
      ...checked,
      scan: { ...checked.scan, evidence: [item] },
      reports: [{ ...report, ref: item.ref }],
    }),
    [item],
  );
});
