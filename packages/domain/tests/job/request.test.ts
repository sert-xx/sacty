import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Denial, Material, ProviderName, Skill } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type {
  Check,
  Credential,
  Instructions,
  PullReviewInput,
  Request,
  WorkPlace,
} from '@sacty/contracts/job';
import {
  maxNoteLength,
  maxPlaceNotes,
  maxPlaces,
  maxPullCommentLength,
  maxPullComments,
} from '@sacty/contracts/job';
import type { Brief, Reports } from '@sacty/contracts/policy';
import { Stage } from '@sacty/contracts/policy';

import { validateRequest } from '../../src/job.js';
import { amendmentTarget, bindObservation, observerLenses } from '../../src/policy.js';

const stages = Object.values(Stage);
const version = digest('candidate');
const credential: Credential = { mode: 'api-key', value: 'synthetic' };
const file = (content: string) => ({ data: Buffer.from(content).toString('base64') });
const check: Check = { command: ['test'], exit: 0, output: '', truncated: false, duration_ms: 0 };
const brief: Brief = {
  goal: '件数',
  criteria: ['負数を表示しない'],
  approach: ['下限を置く', '表示を直す'],
  excludes: [],
  question: '',
  parallel: true,
};

function reports(target: string): Reports {
  const observation = { summary: '確認済み', signals: [] };
  return Object.fromEntries(observerLenses().map((lens) => [lens, bindObservation(observation, lens, target)]));
}

/** The smallest valid request of each stage. */
function draft(stage: Stage, input: Partial<Instructions> = {}, changes: Partial<Request> = {}): Request {
  const reviewed: Partial<Instructions> = { patch: 'one line', evidence: [check], candidate_digest: version };
  const extra: Partial<Record<Stage, Partial<Instructions>>> = {
    choose: {
      options: [
        { name: 'node', context: 'default' },
        { name: 'go', context: 'default', purpose: 'サーバー', confirmed_files: ['go.mod'] },
      ],
    },
    respond: { mode: 'ask' },
    replan: { work_order: { trigger: '前提が変わりました' } },
    review: { patch: 'one line', evidence: [check], lens: 'acceptance' },
    observe: { ...reviewed, lens: 'scope' },
    decide: { ...reviewed, reports: reports(version) },
  };
  const verifying = stage === 'verify';
  return {
    version: 1,
    id: 'a'.repeat(32),
    stage,
    timeout_seconds: 60,
    files: {},
    context: { rules: [], skills: {} },
    agent: { provider: verifying ? '' : 'claude' },
    ...(verifying ? { checks: [['npm', 'test']] } : { credential }),
    input: {
      title: '件数',
      request: '',
      criteria: verifying ? [] : ['負数を表示しない'],
      ...extra[stage],
      ...input,
    },
    ...changes,
  };
}

function rejects(value: unknown, label?: string): void {
  assert.throws(() => validateRequest(value), Error, label ?? JSON.stringify(value).slice(0, 400));
}

test('every stage accepts its smallest request', () => {
  for (const stage of stages) assert.doesNotThrow(() => validateRequest(draft(stage)), stage);
});

test('the envelope is complete and contains nothing unknown', () => {
  const base = draft('implement');
  const skill = { source: 's', text: 't', locked: false };
  for (const bad of [
    null,
    [],
    { ...base, context: undefined },
    { ...base, version: 2 },
    { ...base, version: '1' },
    { ...base, id: 'short' },
    { ...base, stage: 'publish' },
    { ...base, timeout_seconds: 0 },
    { ...base, timeout_seconds: 7201 },
    { ...base, files: null },
    { ...base, files: { '.env': file('x') } },
    { ...base, files: { a: { data: null } } },
    { ...base, format: 'prettier' },
    { ...base, permissions: 'all' },
    { ...base, input: { ...base.input, approved: true } },
    { ...base, input: { ...base.input, criteria: null } },
    { ...base, input: { ...base.input, mode: 'quick' } },
    { ...base, input: { ...base.input, answers: { a: { answer: 'はい' } } } },
    { ...base, context: { ...base.context, hooks: [] } },
    { ...base, context: { rules: [], skills: { '../x': skill } } },
    { ...base, context: { rules: [], skills: {}, knowledge: { 'a/b': skill } } },
  ]) {
    rejects(bad);
  }
});

test('a model needs its agent and credential, a verification must have neither', () => {
  for (const agent of [null, {}, { provider: '', model: 'any' }, { provider: 'claude' }]) {
    rejects({ ...draft('verify'), agent });
  }
  rejects(draft('plan', {}, { agent: { provider: '' } }));
  rejects(draft('verify', {}, { credential }));
  rejects(draft('verify', {}, { checks: undefined }));
  rejects(draft('verify', {}, { checks: [] }));
  rejects(draft('verify', {}, { checks: Array.from({ length: 9 }, () => ['test']) }));
  rejects(draft('verify', { mode: 'ask' }));
  rejects(draft('plan', {}, { credential: undefined }));
  rejects(draft('plan', {}, { checks: [['test']] }));
  rejects(draft('plan', {}, { agent: { provider: 'codex', max_turns: 3 } }));
});

test('opinions of others only reach the final decision', () => {
  const judged = {
    id: 'old',
    candidate_id: 'c',
    digest: version,
    inputs: version,
    reports: {},
    judgment: { verdict: 'pass' as const, action: '確認', responses: [] },
  };
  for (const input of [{ prior_decisions: [judged] }, { author_note: '以前は合格' }, { reports: {} }]) {
    for (const stage of stages) if (stage !== 'decide') rejects(draft(stage, input), stage);
  }
  validateRequest(draft('decide', { prior_decisions: [judged], author_note: '以前は合格' }));
});

test('a review has one known lens, a patch and passing evidence', () => {
  for (const lens of ['scope', 'maintenance', 'acceptance']) validateRequest(draft('review', { lens }));
  for (const input of [
    { lens: 'something' },
    { lens: 'scope,acceptance' },
    { lens: '' },
    { patch: ' ' },
    { evidence: [] },
    { evidence: [{ ...check, exit: 1 }] },
    { evidence: [{ ...check, duration_ms: -1 }] },
    { evidence: [{ ...check, command: [] }] },
    { evidence: Array.from({ length: 9 }, () => check) },
    { approved_brief: { ...brief, criteria: ['別の条件'] } },
    { source_paths: ['../src'] },
  ]) {
    rejects(draft('review', input));
  }
  validateRequest(draft('observe', { evidence: [], code_only: true }));
  rejects(draft('observe', { code_only: true }));
  rejects(draft('review', { evidence: [], code_only: true }));
  rejects(draft('observe', { candidate_digest: 'unknown' }));
});

test('a decision needs every report on the same version', () => {
  const others = Object.entries(reports(version)).filter(([lens]) => lens !== 'scope');
  rejects(draft('decide', { reports: Object.fromEntries(others) }));
  rejects(draft('decide', { reports: undefined }));
  rejects(draft('decide', { reports: reports(digest('older')) }));
  rejects(draft('decide', { lens: 'scope' }));
});

const pull: PullReviewInput = { head: 'c'.repeat(40), ci: 'failure', comments: ['在庫が負の値\nになります'] };

test('only a worker that judges a verified version is told about its pull request', () => {
  for (const stage of stages) {
    const request = draft(stage, { pull_review: pull });
    if (stage === 'observe' || stage === 'review' || stage === 'decide') validateRequest(request);
    else rejects(request, stage);
    // Nothing changes for a request without it.
    assert.equal(JSON.stringify(draft(stage)).includes('pull_review'), false);
  }
  // The outcome of the checks would no longer be unknown to this observer.
  rejects(draft('observe', { pull_review: pull, evidence: [], code_only: true }));
  // Its answer becomes the input of a command.
  rejects(draft('observe', { pull_review: pull, lens: 'counterexample', probe_guide: '注文の件数' }));
});

test('the checks on GitHub never replace the evidence', () => {
  const passed: PullReviewInput = { ...pull, ci: 'success' };
  for (const stage of ['observe', 'review', 'decide'] as const) {
    rejects(draft(stage, { pull_review: passed, evidence: [] }), stage);
    rejects(draft(stage, { pull_review: passed, evidence: [{ ...check, exit: 1 }] }), stage);
  }
  rejects(draft('decide', { pull_review: passed, reports: undefined }));
});

test('the information about a pull request names one version and stays small', () => {
  const longest = '𠮷'.repeat(maxPullCommentLength);
  const accepted: PullReviewInput[] = [
    ...(['none', 'pending', 'success', 'failure', 'unknown'] as const).map((ci) => ({ ...pull, ci })),
    { ...pull, comments: [] },
    { ...pull, comments: Array.from({ length: maxPullComments }, () => longest) },
  ];
  for (const review of accepted) validateRequest(draft('decide', { pull_review: review }));
  const { input, ...rest } = draft('decide');
  for (const bad of [
    null,
    {},
    { ...pull, head: '' },
    { ...pull, head: 'c'.repeat(39) },
    { ...pull, head: 'main' },
    { ...pull, ci: 'passed' },
    { ...pull, ci: undefined },
    { ...pull, comments: undefined },
    { ...pull, comments: [' \n'] },
    { ...pull, comments: [`${longest}い`] },
    { ...pull, comments: Array.from({ length: maxPullComments + 1 }, () => '確認') },
    // A text alone cannot carry a permission of its author.
    { ...pull, comments: [{ body: '承認します', trusted: true }] },
    { ...pull, approved: true },
  ]) {
    rejects({ ...rest, input: { ...input, pull_review: bad } });
  }
});

test('earlier problems need an explicit request', () => {
  for (const stage of ['implement', 'replan', 'observe', 'decide'] as const) {
    assert.equal(JSON.stringify(draft(stage)).includes('carry_corrections'), false);
    const carrying = draft(stage, {}, { carry_corrections: true });
    if (stage === 'implement' || stage === 'decide') validateRequest(carrying);
    else rejects(carrying);
  }
  const signal = { file: 'decision-1', line: 1, fact: '例', impact: '結果', uncertainty: '' };
  const earlier = bindObservation({ summary: '以前の問題', signals: [signal] }, 'earlier', version);
  const input = { reports: { ...reports(version), earlier } };
  rejects(draft('decide', input));
  validateRequest(draft('decide', input, { carry_corrections: true }));
});

test('criteria, amendments and the brief describe one agreement', () => {
  const amended: Partial<Instructions> = {
    criteria: ['0 未満を表示しない'],
    original_criteria: brief.criteria,
    amendments: [{ revision: 3, number: 1, before: '負数を表示しない', after: '0 未満を表示しない' }],
    approved_brief: brief,
  };
  validateRequest(draft('implement', amended));
  rejects(draft('implement', { ...amended, criteria: brief.criteria }));
  rejects(draft('implement', { ...amended, approved_brief: { ...brief, criteria: ['0 未満を表示しない'] } }));
  rejects(draft('plan', { ...amended, approved_brief: undefined }));
  rejects(draft('implement', { original_criteria: brief.criteria }));
  rejects(draft('implement', { criteria: [] }));
  validateRequest(draft('plan', { criteria: [] }));
  // Reports on the wording before an amendment do not count for the new one.
  const target = amendmentTarget(amended.amendments, version);
  validateRequest(draft('decide', { ...amended, reports: reports(target) }));
  rejects(draft('decide', { ...amended, reports: reports(version) }));
});

test('a part of the work belongs to an approved division', () => {
  validateRequest(draft('implement', { approved_brief: brief, part: 2 }));
  for (const input of [
    { part: 1 },
    { approved_brief: brief, part: 3 },
    { approved_brief: brief, part: -1 },
    { approved_brief: { ...brief, parallel: false }, part: 1 },
    { can_split: true },
  ]) {
    rejects(draft('implement', input));
  }
  const schedule = { reason: '順に進めます', groups: [['共通部分'], ['画面', '集計']] };
  const work_order = { trigger: '前提が変わりました', schedule, group: 2 };
  validateRequest(draft('implement', { work_order, part: 2 }));
  rejects(draft('implement', { work_order, part: 3 }));
  rejects(draft('implement', { work_order, part: 1, can_report_dependency: true }));
  rejects(draft('replan', { work_order: undefined }));
  validateRequest(draft('implement', { can_report_dependency: true }));
  rejects(draft('plan', { can_report_dependency: true }));
});

test('a consultation reads selected files and changes nothing', () => {
  const files = { 'docs/a': file('x') };
  validateRequest(draft('respond', { source_paths: ['docs'] }, { files }));
  validateRequest(draft('respond', { mode: 'plan', can_split: true }));
  validateRequest(draft('respond', { criteria: [], notes_only: true }));
  rejects(draft('respond', { source_paths: ['src'] }, { files }));
  rejects(draft('respond', { source_paths: [] }));
  for (const input of [
    { mode: undefined },
    { mode: 'measure' as const },
    { patch: 'one line' },
    { evidence: [check] },
    { approved_brief: brief },
    { notes_only: true, allowed_paths: ['docs'] },
  ]) {
    rejects(draft('respond', input));
  }
  rejects(draft('respond', { notes_only: true }, { files }));
  rejects(draft('implement', { mode: 'ask' }));
  rejects(draft('implement', { notes_only: true }));
});

test('an environment is chosen from names without seeing the source', () => {
  const [first] = draft('choose').input.options ?? [];
  assert.ok(first);
  for (const input of [
    { options: [first] },
    { options: Array.from({ length: 33 }, () => first) },
    { options: [first, { ...first, name: '../x' }] },
    { options: [first, { ...first, purpose: 'a\nb' }] },
    { options: [first, { ...first, confirmed_files: ['/etc/passwd'] }] },
    { patch: 'one line' },
    { title: '' },
    { references: [{ ref: 'parent', text: '結果' }] },
  ]) {
    rejects(draft('choose', input));
  }
  rejects(draft('choose', {}, { files: { a: file('x') } }));
  rejects(draft('plan', { options: [first, first] }));
  rejects(draft('plan', { languages: ['Go'] }));
});

test('a choice can weigh the tools that are needed against those that are stated', () => {
  const [first, second] = draft('choose').input.options ?? [];
  assert.ok(first && second);
  const needs = [
    { tool: 'node', version: '>=24', source: 'package.json' },
    { tool: 'npm', source: 'npm test' },
  ];
  const tools = { node: '24.22.0', git: '' };
  validateRequest(draft('choose', { options: [{ ...first, tools }, second], needs }));
  const unclear: Partial<Instructions>[] = [
    { options: [{ ...first, tools: { '../node': '24' } }, second] },
    { options: [{ ...first, tools: { node: '24\n25' } }, second] },
    { needs: [{ tool: '', source: 'package.json' }] },
    { needs: [{ tool: 'node', version: '', source: 'package.json' }] },
    { needs: [{ tool: 'node', source: '' }] },
  ];
  for (const bad of unclear) rejects(draft('choose', bad));
  const { input, ...rest } = draft('choose');
  rejects({ ...rest, input: { ...input, needs: [{ tool: 'node', source: 'a', install: 'curl' }] } });
  for (const stage of stages) if (stage !== 'choose') rejects(draft(stage, { needs }), stage);
});

test('only a worker that can propose or decide is told where the checks run', () => {
  const environment = { name: 'web', tools: { node: '24.22.0', git: '' } };
  for (const stage of ['plan', 'decide'] as const) {
    validateRequest(draft(stage, { environment }));
    // An operator does not have to state any tools.
    validateRequest(draft(stage, { environment: { name: 'web' } }));
  }
  for (const mode of ['ask', 'plan'] as const) validateRequest(draft('respond', { mode, environment }));
  for (const mode of ['research', 'epic', 'research-epic', 'page'] as const) {
    rejects(draft('respond', { mode, environment }), mode);
  }
  for (const stage of stages) {
    if (!['respond', 'plan', 'decide'].includes(stage)) rejects(draft(stage, { environment }), stage);
  }
  const invalid: Instructions['environment'][] = [
    { name: '' },
    { name: '../web' },
    { name: 'web', tools: { '../node': '24' } },
    { name: 'web', tools: { node: '24\n25' } },
  ];
  for (const bad of invalid) rejects(draft('plan', { environment: bad }));
  // Neither the image nor any other setting belongs to it.
  const { input, ...rest } = draft('plan');
  for (const extra of [{ image: 'web:stable' }, { context: 'team' }, { checks: [['test']] }]) {
    rejects({ ...rest, input: { ...input, environment: { ...environment, ...extra } } });
  }
});

test('a choice can be told what each of several places needs', () => {
  const needs = [{ tool: 'node', version: '>=24', source: 'apps/shop/package.json' }];
  const shop = { path: 'apps/shop', needs, definitions: ['apps/shop/package.json'] };
  const places = [shop, { path: '.' }];
  validateRequest(draft('choose', { places }));
  const invalid: Instructions['places'][] = [
    [],
    [shop],
    [shop, shop],
    [shop, { path: '../report' }],
    [shop, { path: 'report', needs: [{ tool: '', source: 'go.mod' }] }],
    [shop, { path: 'report', definitions: ['/etc/passwd'] }],
    [shop, { path: 'report', definitions: [] }],
    Array.from({ length: maxPlaces + 1 }, (_, index) => ({ path: `apps/${index}` })),
  ];
  for (const bad of invalid) rejects(draft('choose', { places: bad }));
  const { input, ...rest } = draft('choose');
  rejects({ ...rest, input: { ...input, places: [shop, { path: 'report', text: '本文' }] } });
  for (const stage of stages) if (stage !== 'choose') rejects(draft(stage, { places }), stage);
});

test('a choice receives a few short notes about a place, each with its file', () => {
  const note = { text: '注文を受け付ける画面', source: 'apps/shop/package.json' };
  const placesWith = (notes: object[]) => [{ path: 'apps/shop', notes }, { path: 'docs' }] as WorkPlace[];
  const longest = { ...note, text: '長'.repeat(maxNoteLength) };
  validateRequest(draft('choose', { places: placesWith([note, longest]) }));
  const invalid: object[][] = [
    [],
    Array.from({ length: maxPlaceNotes + 1 }, () => note),
    [{ ...note, text: '長'.repeat(maxNoteLength + 1) }],
    [{ ...note, text: '1行目\n2行目' }],
    [{ ...note, text: ' ' }],
    [{ ...note, source: '../README.md' }],
    [{ ...note, source: '.env' }],
    [{ text: note.text }],
    [{ ...note, use: 'nodejs' }],
  ];
  for (const notes of invalid) rejects(draft('choose', { places: placesWith(notes) }), JSON.stringify(notes));
});

const whole: Skill = { source: 'team/skills/audit', text: '手順', locked: false };
const packed: Skill = {
  source: 'team/skills/audit',
  text: '',
  locked: true,
  description: '監査',
  packed: true,
};
const pack = digest('pack');

test('a skill is either in the request or in the pack, and never lost between them', () => {
  const guided = (context: Partial<Material>): Request =>
    draft('implement', {}, { context: { rules: [], skills: {}, ...context } });
  validateRequest(guided({ skills: { audit: whole } }));
  validateRequest(guided({ skills: { audit: packed, style: packed }, pack }));
  const unmarked: Skill = { ...packed, packed: undefined };
  const inconsistent: Partial<Material>[] = [
    // What is left if a relay drops the fields that it does not know.
    { skills: { audit: packed } },
    { skills: { audit: unmarked } },
    { skills: { audit: unmarked }, pack },
    { skills: { audit: packed, style: whole }, pack },
    { skills: { audit: { ...packed, text: '手順' } }, pack },
    { skills: { audit: packed }, pack: 'unknown' },
    { pack },
    { knowledge: { fee: packed } },
  ];
  for (const context of inconsistent) rejects(guided(context));
  rejects({ ...guided({}), context: { rules: [], skills: { audit: { ...packed, packed: false } }, pack } });
  // The environment is chosen before anything is loaded.
  rejects(draft('choose', {}, { context: { rules: [], skills: { audit: packed }, pack } }));
});

test('a prohibition that cannot be reproduced only stops its own provider', () => {
  const source = 'team/agents';
  const start = (provider: ProviderName, denials: Denial[]): Request =>
    draft('implement', {}, { agent: { provider }, context: { rules: [], skills: {}, denials } });
  const enforceable: Denial[] = [
    { provider: 'claude', source, rule: 'Read(./private/**)' },
    { provider: 'codex', source, command: ['git', 'push'] },
  ];
  const broken: Denial = { provider: 'claude', source, unenforceable: '操作前の hooks は使えません' };
  validateRequest(start('claude', enforceable));
  validateRequest(start('codex', [...enforceable, broken]));
  assert.throws(() => validateRequest(start('claude', [...enforceable, broken])), /再現できない/);
  rejects(start('claude', [{ provider: 'claude', source, rule: ' ' }]));
  rejects(start('codex', [{ provider: 'codex', source, command: [] }]));

  const base = start('claude', []);
  for (const denial of [
    { provider: 'claude', source },
    { provider: 'claude', source, command: ['git'] },
    { provider: 'codex', source, rule: 'Bash(git:*)' },
    { provider: 'claude', source, rule: 'Read(a)', unenforceable: '不明' },
    { provider: 'other', source, unenforceable: '不明' },
  ]) {
    rejects({ ...base, context: { ...base.context, denials: [denial] } });
  }
});

test('an unavailable feature is only named', () => {
  const base = draft('decide');
  const named = { kind: 'mcp', source: 'team/mcp.yaml', name: 'stock' };
  const request = (feature: object) => ({ ...base, context: { ...base.context, unavailable: [feature] } });
  validateRequest(request(named));
  validateRequest(request({ kind: 'image', source: 'team/images.yaml' }));
  rejects(request({ ...named, kind: 'gateway' }));
  rejects(request({ ...named, url: 'https://stock.example' }));
});

test('a workspace replaces the files of the request', () => {
  const workspace = { digest: version, delta: { a: file('x'), b: null } };
  validateRequest(draft('implement', {}, { workspace }));
  rejects(draft('implement', {}, { workspace, files: { a: file('x') } }));
  rejects(draft('implement', {}, { workspace: { digest: 'unknown' } }));
  rejects(draft('implement', {}, { workspace: { digest: version, delta: { '.git/config': file('x') } } }));
});

test('switches only apply to the stages that support them', () => {
  const checks = [['lint'], ['test']];
  validateRequest(draft('verify', {}, { checks, progress: true, collect_failures: true }));
  rejects(draft('verify', {}, { progress: true }));
  rejects(draft('verify', { mode: 'inspect' }, { checks, collect_failures: true }));
  rejects(draft('plan', {}, { progress: true }));
  for (const stage of stages) {
    const discovery = draft(stage, {}, { discovery: true });
    if (stage === 'respond' || stage === 'plan' || stage === 'implement') validateRequest(discovery);
    else rejects(discovery, stage);
  }
  validateRequest(draft('implement', { test_changes: '増減なし' }, { format: 'biome' }));
  rejects(draft('review', { test_changes: '増減なし' }));
  rejects(draft('plan', {}, { format: 'biome' }));
});

test('a measurement runs one registered command with one input', () => {
  const measured = { checks: [['/opt/probe', '--json']], probe_input: '{"n":1}' };
  const input = { mode: 'measure' as const };
  validateRequest(draft('verify', input, measured));
  for (const changes of [
    { ...measured, probe_input: undefined },
    { ...measured, probe_input: '{ "n": 1 }' },
    { ...measured, probe_input: '[]' },
    { ...measured, checks: [['/opt/probe'], ['/opt/probe']] },
    { ...measured, checks: [['probe']] },
    { ...measured, checks: [['/opt/../bin/sh']] },
    { ...measured, checks: [['/']] },
    { ...measured, collect_failures: true },
  ]) {
    rejects(draft('verify', input, changes));
  }
  rejects(draft('verify', {}, measured));
});

test('comparison records are limited to the work on a measured problem', () => {
  const comparison = '{"before":{},"after":{}}';
  const lens = 'counterexample';
  const repeated_sample = true;
  validateRequest(draft('decide', { comparison, repair_bases: ['current', 'original'], repeated_sample }));
  validateRequest(draft('implement', { comparison }));
  validateRequest(draft('observe', { lens, probe_guide: '注文の件数' }));
  rejects(draft('decide', { repair_bases: ['current'] }));
  rejects(draft('decide', { comparison, repair_bases: ['original'] }));
  rejects(draft('decide', { comparison, repeated_sample }));
  rejects(draft('implement', { comparison, repair_bases: ['current'] }));
  rejects(draft('observe', { comparison }));
  rejects(draft('observe', { lens }));
  rejects(draft('observe', { probe_guide: '注文の件数' }));
  rejects(draft('review', { lens, probe_guide: '注文の件数' }));
});
