import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExternalReview, PullSnapshot, ReviewAnalysis, ReviewFinding } from '@sacty/contracts/reviews';
import {
  applyAnalysis,
  changedLines,
  reviewInput,
  reviewKey,
  reviewPass,
  revisionOf,
} from '../src/reviews/assessment.js';
import { assessChange } from '../src/reviews/risk.js';
import { isResult } from '../src/job/wire.js';

const review: ExternalReview = { github: 'org/repo', number: 5, rounds: [] };
const patch = '@@ -1,2 +1,2 @@\n context\n-old\n+wrong\n@@ -18,0 +19,1 @@\n+more';
const snapshot: PullSnapshot = {
  ...review,
  url: 'https://github.com/org/repo/pull/5',
  base: 'a'.repeat(40),
  head: 'b'.repeat(40),
  branch: 'main',
  ref: 'feature',
  fork: false,
  open: true,
  writable: true,
  ci: 'success',
  title: 'Improve output',
  body: '',
  files: [{ path: 'src/app.ts', patch }],
  comments: [],
  omissions: [],
};
const observation = {
  path: 'src/app.ts',
  line: 2,
  quote: 'wrong',
  fact: 'old became wrong',
  impact: 'the client cannot parse it',
};
const analysis: ReviewAnalysis = {
  summary: 'Checked output',
  observations: [],
  decisions: [],
  perspectives: [],
  risk: { level: 'low', impact: 'no visible change', evidence: 'CI', gaps: [], check: 'review output' },
};
test('only exact right-side evidence is adopted; incomplete synthesis never becomes a clean review', () => {
  const lines = changedLines(snapshot.files).get('src/app.ts');
  assert.deepEqual(
    [...(lines ?? [])],
    [
      [2, 'wrong'],
      [19, 'more'],
    ],
  );
  const round = revisionOf(snapshot, 1),
    thread = { ...review, rounds: [round] };
  assert.equal(
    applyAnalysis(thread, snapshot, {
      ...analysis,
      observations: [
        observation,
        observation,
        { ...observation, line: 1, quote: 'not in the file', fact: 'another' },
      ],
      perspectives: [{ name: 'compatibility', reason: 'API change' }],
    }),
    false,
  );
  assert.equal(reviewPass(round), 'specialist');
  assert.equal(applyAnalysis(thread, snapshot, analysis), false);
  assert.equal(reviewPass(round), 'decision');
  assert.equal(applyAnalysis(thread, snapshot, analysis), true);
  assert.deepEqual(
    round.findings.map((f) => f.state),
    ['waiting', 'unsupported'],
  );
  assert.equal(round.risk?.level, 'unknown');
});
test('server is part of the one review history, capitalization is not', () => {
  assert.equal(reviewKey('o/r', 1), reviewKey('O/R', 1));
  assert.notEqual(reviewKey('o/r', 1), reviewKey('code.test/o/r', 1));
});
test('risk has a floor independent of finding counts and patch size', () => {
  assert.equal(assessChange(['db/change.sql'], '+DROP TABLE invoices', [], analysis.risk).level, 'high');
  assert.equal(assessChange(['auth/rules.ts'], '+return true', []).level, 'high');
  assert.equal(assessChange(['README.md'], '+note', ['CI missing']).level, 'unknown');
  assert.equal(assessChange(['docs/reference.md'], '+docs'.repeat(12000), []).level, 'low');
  assert.equal(assessChange(['api/v1.ts'], '-old\n+new', []).level, 'medium');
});

test('a canceled round cannot erase history or justify fixed claims for missing files', () => {
  const previous = revisionOf(snapshot, 1);
  previous.summary = 'observed';
  previous.findings = [
    { ...observation, id: 'known', state: 'open', why: 'incorrect', since: 1, posted: '43' },
  ];
  const packet = { ...snapshot, files: [], unreadable: [observation.path], head: 'c'.repeat(40) };
  const round = revisionOf(packet, 3);
  const active = { ...review, rounds: [previous, revisionOf(snapshot, 2), round] };
  applyAnalysis(active, packet, analysis);
  applyAnalysis(active, packet, { ...analysis, decisions: [{ id: 'known', state: 'fixed', why: 'absent' }] });
  assert.equal(round.findings[0].posted, '43');
  assert.equal(round.findings[0].state, 'waiting');
  round.findings[0].state = 'fixed';
  const reply = revisionOf(packet, 4);
  active.rounds.push(reply);
  applyAnalysis(active, packet, analysis);
  applyAnalysis(active, packet, analysis);
  assert.equal(reply.findings[0].state, 'fixed');
});
test('a repeated line at different locations retains separate findings', () => {
  const packet = { ...snapshot, files: [{ path: observation.path, patch: '@@ -0,0 +1,2 @@\n+wrong\n+wrong' }] };
  const round = revisionOf(packet, 1),
    active = { ...review, rounds: [round] };
  applyAnalysis(active, packet, {
    ...analysis,
    observations: [observation, observation, { ...observation, line: 1 }],
  });
  applyAnalysis(active, packet, analysis);
  assert.deepEqual(
    round.findings.map((row) => row.line),
    [2, 1],
  );
});

test('one unique quote repairs an off-by-one report while an ambiguous matching quote stays unsupported', () => {
  for (const unique of [true, false]) {
    const packet = unique
      ? snapshot
      : { ...snapshot, files: [{ path: observation.path, patch: '@@ -0,0 +1,2 @@\n+wrong\n+wrong' }] };
    const round = revisionOf(packet, 1),
      thread = { ...review, rounds: [round] };
    applyAnalysis(thread, packet, { ...analysis, observations: [{ ...observation, line: 3 }] });
    applyAnalysis(thread, packet, analysis);
    assert.equal(round.observations[0].observations[0].line, 3);
    assert.equal(round.findings[0].line, unique ? 2 : 3);
    assert.equal(round.findings[0].state, unique ? 'waiting' : 'unsupported');
  }
});

test('even a withdrawn or rejected observation keeps its publication record on a later regression', () => {
  for (const state of ['duplicate', 'outside', 'unsupported'] as const) {
    const previous = revisionOf(snapshot, 1);
    previous.summary = 'earlier';
    previous.findings = [{ ...observation, id: 'a', state, why: 'old discussion', since: 1, posted: '42' }];
    const packet = { ...snapshot, head: 'c'.repeat(40) };
    const latest = revisionOf(packet, 2),
      thread = { ...review, rounds: [previous, latest] };
    applyAnalysis(thread, packet, { ...analysis, observations: [observation] });
    applyAnalysis(thread, packet, { ...analysis, decisions: [{ id: 'a', why: 'confirmed', state: 'open' }] });
    assert.equal(latest.findings.length, 1);
    assert.equal(latest.findings[0].posted, '42');
    assert.equal(latest.findings[0].state, 'open');
  }
});

function partialReview(path = observation.path, quote = 'clamp(round(value))', twice = false) {
  const before = revisionOf(snapshot, 1);
  before.summary = 'two symptoms';
  before.findings = [
    {
      ...observation,
      fact: 'negative and rounded',
      id: 'old',
      since: 1,
      posted: '42',
      state: 'waiting',
      why: 'changed',
    },
  ];
  if (twice) before.findings.push({ ...before.findings[0], id: 'other', state: 'open', posted: '43' });
  const packet = {
    ...snapshot,
    head: 'e'.repeat(40),
    files: [{ path, patch: '@@ -1 +1 @@\n-wrong\n+clamp(round(value))' }],
  };
  const round = revisionOf(packet, 2);
  const thread = { ...review, rounds: [before, round] };
  const fresh = { path, line: 1, quote, fact: '0.75 becomes 0', impact: 'balance too low' };
  applyAnalysis(thread, packet, { ...analysis, observations: [fresh] });
  const { candidates } = JSON.parse(reviewInput(thread, packet).context) as { candidates: ReviewFinding[] };
  const next = candidates.at(-1);
  assert.ok(next);
  const id = next.id;
  const carry = { id: 'old', state: 'open', why: 'clamping fixed, rounding remains', evidence_id: id } as const;
  const duplicate = { id, state: 'duplicate', why: 'same remaining issue' } as const;
  const finish = (...decisions: ReviewAnalysis['decisions']) =>
    applyAnalysis(thread, packet, { ...analysis, decisions });
  return { before, round, thread, packet, fresh, carry, duplicate, finish };
}

test('a partial fix carries only the current evidence under the previously posted id', () => {
  const { before, round, thread, packet, fresh, carry, duplicate, finish } = partialReview();
  finish(carry, duplicate);
  assert.deepEqual(round.findings[0], {
    ...fresh,
    id: 'old',
    state: 'open',
    why: carry.why,
    since: 1,
    posted: '42',
  });
  assert.equal(round.findings[1].state, 'duplicate');
  assert.equal(before.findings[0].fact, 'negative and rounded');
  const fixed = { ...packet, head: 'f'.repeat(40), files: [] };
  const last = revisionOf(fixed, 3);
  thread.rounds.push(last);
  applyAnalysis(thread, fixed, analysis);
  applyAnalysis(thread, fixed, {
    ...analysis,
    decisions: [{ id: 'old', state: 'fixed', why: 'verified both' }],
  });
  assert.deepEqual(
    last.findings.map((f) => [f.id, f.posted, f.state]),
    [['old', '42', 'fixed']],
  );
});

test('replacing a quote requires one explicit reference and a unique ruling for each side', () => {
  for (const mode of [
    'absent',
    'stale',
    'unknown',
    'unrelated',
    'missing',
    'ambiguous',
    'reused',
    'conflicting',
    'omitted',
  ]) {
    const { before, round, carry, duplicate, finish } = partialReview(
      mode === 'unrelated' ? 'other.ts' : undefined,
      mode === 'stale' ? 'not on this line' : undefined,
      mode === 'reused',
    );
    if (mode === 'omitted') before.findings[0].omitted = 'leave it';
    const reference = mode === 'absent' ? '' : mode === 'unknown' ? 'missing' : carry.evidence_id;
    finish(
      { ...carry, evidence_id: reference },
      ...(mode === 'missing' ? [] : [duplicate]),
      ...(mode === 'ambiguous' ? [duplicate] : []),
      ...(mode === 'reused' ? [{ ...carry, id: 'other' }] : []),
      ...(mode === 'conflicting' ? [carry] : []),
    );
    assert.equal(round.findings[0].state, 'waiting', mode);
    assert.equal(round.findings[0].quote, 'wrong', mode);
    assert.equal(round.findings[0].posted, '42', mode);
    assert.equal(round.risk?.level, 'unknown', mode);
  }
});

test('conflicting rulings cannot turn a cited finding into another post or hide unrelated findings', () => {
  for (const path of [observation.path, 'other.ts']) {
    const { round, carry, duplicate, finish } = partialReview(path);
    finish(carry, { ...duplicate, state: 'open' });
    assert.equal(round.findings[0].state, 'waiting');
    assert.equal(round.findings[1].state, path === observation.path ? 'waiting' : 'open');
  }
});

test('review results accept both the earlier format and explicit evidence ids, not unstructured references', () => {
  const result = (extra: object) =>
    isResult({
      usage: { input_tokens: 2, output_tokens: 1 },
      analysis: { ...analysis, decisions: [{ id: 'a', state: 'open', why: 'still present', ...extra }] },
    });
  assert.ok(result({}));
  assert.ok(result({ evidence_id: '' }));
  assert.ok(result({ evidence_id: 'current' }));
  assert.equal(result({ evidence_id: ['current'] }), false);
});

test('contradictory links cannot clear a previous finding or make the new evidence postable', () => {
  for (const conflict of ['fixed', 'duplicate', 'repeated', 'omitted']) {
    const { before, round, carry, duplicate, finish } = partialReview();
    if (conflict === 'omitted') before.findings[0].omitted = 'skip this thread';
    if (conflict === 'fixed') finish({ ...carry, state: 'fixed' }, duplicate);
    else
      finish(
        { ...carry, state: conflict === 'duplicate' ? 'duplicate' : 'open' },
        ...(conflict === 'repeated' ? [carry] : []),
        { ...duplicate, state: 'open' },
      );
    assert.equal(round.findings[0].state, 'waiting', conflict);
    assert.ok(!round.findings.some((f) => f.state === 'open' && !f.omitted), conflict);
    assert.equal(round.risk?.level, 'unknown');
  }
});

test('an observation held for a conflict can be used only if verified again this round', () => {
  for (const repeat of [true, false]) {
    const { thread, packet, fresh, carry, duplicate, finish } = partialReview();
    finish(carry, { ...duplicate, state: 'open' });
    const next = revisionOf(packet, 3);
    thread.rounds.push(next);
    applyAnalysis(thread, packet, { ...analysis, observations: repeat ? [fresh] : [] });
    applyAnalysis(thread, packet, { ...analysis, decisions: [carry, duplicate] });
    assert.equal(next.findings[0].state, repeat ? 'open' : 'waiting');
    assert.equal(next.findings[0].posted, '42');
    assert.equal(next.findings[0].quote, repeat ? fresh.quote : 'wrong');
  }
});

test('the explicit evidence takes precedence over a different line matching the old quote', () => {
  const { before, carry, duplicate, fresh } = partialReview();
  const packet = {
    ...snapshot,
    head: 'e'.repeat(40),
    files: [{ path: observation.path, patch: '@@ -1 +1,2 @@\n-wrong\n+clamp(round(value))\n+wrong' }],
  };
  before.findings[0].line = 1;
  const next = revisionOf(packet, 2);
  const thread = { ...review, rounds: [before, next] };
  applyAnalysis(thread, packet, { ...analysis, observations: [fresh] });
  applyAnalysis(thread, packet, { ...analysis, decisions: [carry, duplicate] });
  assert.equal(next.findings[0].state, 'open');
  assert.equal(next.findings[0].quote, fresh.quote);
  assert.equal(next.findings[0].line, 1);
});

test('a new contradiction cannot silently inherit a fixed verdict on the same commit', () => {
  for (const linked of [true, false]) {
    const { before, packet, fresh, carry, duplicate } = partialReview();
    const settled = revisionOf(packet, 2);
    settled.summary = 'believed fixed';
    settled.findings = [{ ...before.findings[0], state: 'fixed' }];
    const next = revisionOf(packet, 3);
    const thread = { ...review, rounds: [settled, next] };
    applyAnalysis(thread, packet, { ...analysis, observations: [fresh] });
    applyAnalysis(thread, packet, {
      ...analysis,
      decisions: [{ ...carry, evidence_id: linked ? duplicate.id : '' }, duplicate],
    });
    assert.equal(next.findings[0].state, 'waiting');
    assert.equal(next.findings[0].posted, '42');
    assert.equal(next.risk?.level, 'unknown');
  }
});
