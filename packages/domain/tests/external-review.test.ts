import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExternalReview, PullSnapshot, ReviewAnalysis } from '@sacty/contracts/reviews';
import { applyAnalysis, changedLines, reviewKey, reviewPass, revisionOf } from '../src/reviews/assessment.js';
import { assessChange } from '../src/reviews/risk.js';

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
