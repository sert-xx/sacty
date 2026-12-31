import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Contexts, KnowledgeProposal, Settings } from '@sacty/application/ports';
import type { GitLayer } from '@sacty/contracts/config';
import type { ContextEdit } from '@sacty/contracts/task';

import { ContextGitError, createContexts } from '../../src/contextgit.js';
import { failsWith, FakeGitHub, remote, settings } from './support.js';

const team: GitLayer = {
  name: 'team',
  github: remote,
  ref: 'refs/heads/main',
  write: 'pull_request',
  decisions: true,
};

const files = { 'instructions/common.md': '共通の方針', 'src/main.ts': 'unrelated' };

interface Fixture {
  github: FakeGitHub;
  contexts: Contexts;
  current: Settings;
}

function prepare(layer: GitLayer = team, texts: Record<string, string> = files): Fixture {
  const github = new FakeGitHub(texts);
  const current = settings({ base: { git: [layer] }, sub: { extends: ['base'] } });
  return { github, contexts: createContexts(github.api), current };
}

/** A lesson of a task, together with the versions that the task was given. */
async function lesson(
  { contexts, current }: Fixture,
  overrides: Partial<KnowledgeProposal> = {},
): Promise<{ edit: ContextEdit; proposal: KnowledgeProposal }> {
  const { base } = await contexts.load(current.config, ['base'], { project: 'sample' });
  const versions = base.versions ?? [];
  return {
    edit: {
      profile: 'base',
      layer: 'team',
      commit: versions[0].commit,
      file: 'knowledge/ui.md',
      text: '# 表示のテスト\n\n対象の行に限定して確認する。\n',
    },
    proposal: {
      project: 'sample',
      decision: false,
      evidence: 'study',
      versions,
      permit: () => Promise.resolve(),
      ...overrides,
    },
  };
}

test('only the text of the selected directory is requested', async () => {
  const layer: GitLayer = { name: 'team', github: remote, ref: 'refs/tags/v1', directory: 'docs/rules' };
  const text = '長い規約'.repeat(40);
  const { github, contexts, current } = prepare(layer, {
    'docs/rules/rules/style.md': text,
    'docs/rules/run.sh': 'false',
    'docs/other.md': '対象外',
    'src/main.ts': 'unrelated',
  });
  const { base, sub } = await contexts.load(current.config, ['base', 'sub'], {});
  assert.equal(base.versions?.[0].commit, github.head);
  assert.deepEqual(base.stages.plan?.rules, [{ name: 'style', source: 'team/rules/style.md', text }]);
  assert.equal(base.digest, sub.digest);
  assert.equal(github.reads.filter((name) => name.startsWith('blobs/')).length, 1);

  layer.directory = 'docs/missing';
  await assert.rejects(contexts.load(current.config, ['base'], {}), /対象の規約ファイルがありません/);
  layer.directory = 'docs/other.md';
  await assert.rejects(contexts.load(current.config, ['base'], {}), failsWith('read'));
});

test('a lesson becomes one draft even if every reply is lost', async () => {
  const fixture = prepare();
  const { github, contexts, current } = fixture;
  const { edit, proposal } = await lesson(fixture);
  const preview = await contexts.propose(current, edit, proposal);
  assert.equal(preview.url, undefined);
  assert.equal(preview.policy, 'pull_request');
  assert.match(preview.diff, /^\+# 表示のテスト$/m);
  assert.ok(preview.applies?.includes('base / implement'));
  assert.ok(preview.applies?.includes('sub / decide'));
  assert.deepEqual(github.writes, []);

  github.lost.add('refs').add('pulls');
  const confirmed = { ...edit, preview: preview.preview };
  const saved = await contexts.propose(current, confirmed, proposal);
  assert.equal(saved.url, `https://github.com/${remote}/pull/7`);
  assert.equal(saved.pull, 'open');
  assert.deepEqual(await contexts.propose(current, confirmed, proposal), saved);
  assert.equal(github.written('commits').length, 1);

  const branch = `sacty-v2/context-${preview.preview.slice(0, 24)}`;
  assert.deepEqual(github.written('refs'), [{ ref: `refs/heads/${branch}`, sha: saved.commit }]);
  const [pull, ...others] = github.written('pulls');
  assert.deepEqual(others, []);
  assert.equal(pull.draft, true);
  assert.equal(pull.head, branch);
  assert.equal(pull.base, 'main');
  assert.doesNotMatch(JSON.stringify(github.writes), /study/);
});

test('a repeated confirmation finds its pull request whatever happened to it', async () => {
  const events: [string, (github: FakeGitHub) => void][] = [
    ['open', (github) => (github.head = 'e'.repeat(40))],
    ['closed', (github) => github.finish(false)],
    ['merged', (github) => github.finish(true)],
  ];
  for (const [state, happen] of events) {
    const fixture = prepare();
    const { github, contexts, current } = fixture;
    const { edit, proposal } = await lesson(fixture);
    const { preview } = await contexts.propose(current, edit, proposal);
    const confirmed = { ...edit, preview };
    const saved = await contexts.propose(current, confirmed, proposal);
    happen(github);
    assert.deepEqual(await contexts.propose(current, confirmed, proposal), { ...saved, pull: state }, state);

    // The same branch does not make another confirmation valid.
    const changed = { ...proposal, evidence: 'other' };
    await assert.rejects(contexts.propose(current, confirmed, changed), failsWith('conflict'), state);
    const withdrawn = { ...proposal, permit: () => Promise.reject(new Error('共有を停止しました')) };
    await assert.rejects(contexts.propose(current, confirmed, withdrawn), /共有を停止しました/, state);
    for (const kind of ['commits', 'refs', 'pulls'] as const) {
      assert.equal(github.written(kind).length, 1, `${state} ${kind}`);
    }
  }
});

test('a proposal is bound to its evidence, its versions and its permission', async () => {
  const fixture = prepare();
  const { contexts, current } = fixture;
  const { edit, proposal } = await lesson(fixture);
  const { preview } = await contexts.propose(current, edit, proposal);
  const confirmed = { ...edit, preview };
  await assert.rejects(
    contexts.propose(current, confirmed, { ...proposal, evidence: 'other' }),
    failsWith('conflict'),
  );
  const versions = [{ ...proposal.versions[0], directory: 'other' }];
  await assert.rejects(contexts.propose(current, edit, { ...proposal, versions }), failsWith('conflict'));

  const refused: [Partial<ContextEdit>, Partial<KnowledgeProposal>][] = [
    [{ file: 'instructions/common.md' }, {}],
    [{ file: 'decisions/sample/ui.md' }, {}],
    [{ file: 'decisions/other/ui.md' }, { decision: true }],
    [{ file: 'knowledge/ui.md' }, { decision: true }],
    [{ issue: 1 }, {}],
    [{}, { evidence: '' }],
    [{}, { versions: [] }],
  ];
  for (const [change, terms] of refused) {
    const attempt = contexts.propose(current, { ...edit, ...change }, { ...proposal, ...terms });
    await assert.rejects(attempt, failsWith('policy'), JSON.stringify([change, terms]));
  }

  const direct = settings({ base: { git: [{ ...team, write: 'direct' }] } });
  await assert.rejects(contexts.propose(direct, confirmed, proposal), failsWith('policy'));
});

test('a withdrawn permission stops the next visible step', async () => {
  const steps = [[], ['trees', 'commits'], ['trees', 'commits', 'refs']];
  for (const [index, expected] of steps.entries()) {
    const fixture = prepare();
    const { github, contexts, current } = fixture;
    const withdrawn = new Error('共有を停止しました');
    let calls = 0;
    const permit = (): Promise<void> => {
      calls++;
      return calls > index ? Promise.reject(withdrawn) : Promise.resolve();
    };
    const { edit, proposal } = await lesson(fixture, { permit });
    const { preview } = await contexts.propose(current, edit, proposal);
    assert.equal(calls, 0);
    await assert.rejects(contexts.propose(current, { ...edit, preview }, proposal), (error: unknown) => {
      if (index < 2) return error === withdrawn;
      return error instanceof ContextGitError && error.code === 'interrupted' && error.cause === withdrawn;
    });
    assert.deepEqual(
      github.writes.map(({ kind }) => kind),
      expected,
    );
  }
});

test('a decision can follow its branch but a lesson cannot', async () => {
  const fixture = prepare();
  const { github, contexts, current } = fixture;
  const { edit, proposal } = await lesson(fixture);
  const decision = { ...proposal, decision: true };
  const rule = { ...edit, file: 'decisions/sample/price.md', text: '# 発券\n\n手数料は不要。\n' };
  const first = await contexts.propose(current, rule, decision);
  assert.ok(first.applies?.includes('sample / base / plan'));

  github.head = 'e'.repeat(40);
  await assert.rejects(contexts.propose(current, edit, proposal), failsWith('conflict'));
  await assert.rejects(
    contexts.propose(current, { ...rule, preview: first.preview }, decision),
    failsWith('conflict'),
  );
  const second = await contexts.propose(current, rule, decision);
  assert.equal(second.base, github.head);
  const saved = await contexts.propose(current, { ...rule, preview: second.preview }, decision);
  assert.match(String(github.written('pulls')[0].body), /プロジェクト `sample` の判断/);
  assert.ok(saved.url);

  // The confirmed version is neither the one of the task nor the latest one.
  github.finish(true);
  const repeated = await contexts.propose(current, { ...rule, preview: second.preview }, decision);
  assert.deepEqual(repeated, { ...saved, pull: 'merged' });
  assert.equal(github.written('pulls').length, 1);
});

test('a name used by an unread project is refused without naming the project', async () => {
  const fixture = prepare(team, { ...files, 'decisions/other/price.md': '非公開' });
  fixture.github.unreadable.add('decisions/other/price.md');
  const { contexts, current } = fixture;
  const { edit, proposal } = await lesson(fixture);
  await contexts.propose(current, edit, proposal);
  await assert.rejects(
    contexts.propose(current, { ...edit, file: 'knowledge/price.md' }, proposal),
    (error: unknown) => error instanceof Error && /price/.test(error.message) && !/other/.test(error.message),
  );
});

test('knowledge must not become an instruction or stay hidden', async () => {
  const fixture = prepare(team, { ...files, 'knowledge/seed.md': '既存' });
  const { contexts, current } = fixture;
  const { edit, proposal } = await lesson(fixture);
  const alias = { ...team, directory: 'knowledge', decisions: undefined };
  const aliased = settings({ ...current.config.contexts, other: { git: [alias] } });
  await assert.rejects(contexts.propose(aliased, edit, proposal), failsWith('policy'));

  const cover: GitLayer = { ...team, name: 'cover', directory: 'cover', decisions: undefined };
  const covered = prepare(team, { ...files, 'cover/knowledge/ui.md': '優先' });
  covered.current = settings({ base: { git: [team, cover] } });
  const hidden = await lesson(covered);
  await assert.rejects(covered.contexts.propose(covered.current, hidden.edit, hidden.proposal), /隠れる知識/);
});

test('a change by a person can refer to an issue', async () => {
  const fixture = prepare();
  const { github, contexts, current } = fixture;
  const { edit } = await lesson(fixture);
  const change = { ...edit, file: 'rules/style.md', text: '用語をそろえる', issue: 12 };
  const { preview } = await contexts.edit(current, change);
  await contexts.edit(current, { ...change, preview });
  const [pull] = github.written('pulls');
  assert.equal(pull.head, `feat/issue-12-context-${preview.slice(0, 12)}`);
  assert.match(String(pull.body), /Closes #12$/);
  await assert.rejects(contexts.edit(current, { ...change, issue: 13, preview }), failsWith('conflict'));

  github.finish(false);
  assert.equal((await contexts.edit(current, { ...change, preview })).pull, 'closed');
  assert.equal(github.written('pulls').length, 1);
});

test('a direct change needs the displayed commit on GitHub too', async () => {
  const fixture = prepare({ ...team, write: 'direct' });
  const { github, contexts, current } = fixture;
  const { edit } = await lesson(fixture);
  const change = { ...edit, file: 'rules/style.md', text: '用語をそろえる' };
  const { preview, base } = await contexts.edit(current, change);

  // Another change arrives between the last check and the write.
  const racing = createContexts((path, signal, payload) => {
    if (path === 'graphql') github.head = 'e'.repeat(40);
    return github.api(path, signal, payload);
  });
  await assert.rejects(racing.edit(current, { ...change, preview }), failsWith('conflict'));

  github.head = base;
  const saved = await contexts.edit(current, { ...change, preview });
  assert.equal(saved.commit, github.head);
  assert.equal(saved.url, `https://github.com/${remote}/commit/${saved.commit}`);
  assert.deepEqual(github.written('refs'), []);
});
