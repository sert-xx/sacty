import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { ProposalPermission } from '@sacty/contracts/project';
import type { DefinitionTexts, ProjectEdit, SettingsImpact } from '@sacty/contracts/project-edit';
import type { Creator } from '@sacty/contracts/task';
import type { GitRules, RepositoryPermission } from '@sacty/domain/project';

import type { ApplicationErrorCode } from '../src/errors.js';
import type { Definitions, FoundProposal, PreparedChange, ProposalRecord } from '../src/ports.js';
import { createProjectEditing } from '../src/project-editing.js';
import type { ProjectEditing } from '../src/service.js';

const url = 'https://github.com/example/stock-context.git';
const pull = 'https://github.com/example/stock-context/pull/7';
const first: Creator = { id: 'user-1', name: '依頼者', source: 'oidc' };
const second: Creator = { id: 'user-2', name: '別の人', source: 'oidc' };
const older = 'c'.repeat(40);
const start: DefinitionTexts = { project: 'version: 1\nname: 在庫\n', repositories: 'repositories: {}\n' };
const changed = 'version: 1\nname: 在庫管理\n';

function settings(): Config {
  return {
    version: 1,
    defaults: {
      context: 'default',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 1,
    },
    projects: { notes: { source: 'notes', path: '', branch: '', checks: [], max_files: 0, max_lines: 0 } },
    registrations: { stock: url },
    registration_faults: { broken: { code: 'invalid', message: '登録に不備があります' } },
    providers: {},
    agents: {},
  };
}

/** One repository whose content the test changes directly, as other people would. */
function createWorld() {
  const state = {
    config: settings(),
    revision: 1,
    permission: 'granted' as RepositoryPermission,
    proposal: { github: 'example/stock-context' } as ProposalPermission,
    commit: 'd'.repeat(40),
    texts: { ...start },
    impacts: [] as SettingsImpact[],
    refusal: undefined as string | undefined,
    /** Runs after the change was compared for the last time. */
    meanwhile: (): void => {},
    loseReply: false,
  };
  const history = new Map<string, DefinitionTexts>([[older, { project: start.project }]]);
  const made: FoundProposal[] = [];
  const kept: ProposalRecord[] = [];
  const calls: string[] = [];
  const version = () => ({ url, commit: state.commit, digest: digest(state.texts) });

  const git: GitRules = {
    sameRepository: (a, b) => a.replace(/\.git$/, '') === b.replace(/\.git$/, ''),
    permission: () => state.permission,
    permitsDirectory: () => false,
    assignsCheckout: () => false,
  };
  const definitions: Definitions = {
    async read() {
      calls.push('read');
      return {
        ...version(),
        branch: 'main',
        files: state.texts,
        permission: state.proposal,
        history: [{ commit: older, at: 1, title: '登録' }],
        proposals: made,
      };
    },
    async prepare(_source, edit): Promise<PreparedChange> {
      calls.push('prepare');
      const after = edit.restore === undefined ? { ...state.texts, ...edit.files } : history.get(edit.restore);
      assert.ok(after);
      return {
        base: version(),
        branch: 'main',
        before: state.texts,
        after,
        digest: digest(after),
        diff: `-${state.texts.project}+${after.project}`,
        title: 'プロジェクトの設定を変更',
        body: edit.reason,
        impacts: state.impacts,
        permission: state.proposal,
        refusal: state.refusal,
      };
    },
    async find(_source, { files }, reference) {
      calls.push('find');
      const found = made.find((proposal) => proposal.reference === reference);
      // Every edit that is sent a second time here was made for the first version.
      return found && { ...found, wanted: digest({ ...start, ...files }) };
    },
    async propose(_source, change, reference, permit) {
      calls.push('propose');
      state.meanwhile();
      await permit();
      const proposal: FoundProposal = { url: pull, state: 'open', digest: change.digest, reference };
      made.push(proposal);
      if (state.loseReply) throw Object.assign(new Error('結果を確認できません'), { code: 'write' });
      return proposal;
    },
  };
  const deps = {
    now: () => 1000,
    settings: async () => ({ config: state.config, git, revision: state.revision }),
    definitions,
    proposalRecords: {
      keep: async (record: ProposalRecord) => void kept.push(record),
      find: async (references: readonly string[]) =>
        kept.filter(({ reference }) => references.includes(reference)),
    },
  };
  return { state, history, made, kept, calls, deps, service: createProjectEditing(deps) };
}

function editOf(changes: Partial<ProjectEdit> = {}): ProjectEdit {
  return { base: digest(start), files: { project: changed }, reason: '表示名を直す', ...changes };
}

async function confirmed(service: ProjectEditing, edit = editOf()): Promise<ProjectEdit> {
  const { change } = await service.editProject('stock', edit, first);
  assert.ok(change?.preview);
  return { ...edit, preview: change.preview };
}

function refuses(code: ApplicationErrorCode, message = /./): object {
  return { name: 'ApplicationError', code, message };
}

test('a name only leads to the repository that is registered and permitted', async () => {
  const { calls, service, state } = createWorld();
  for (const [name, expected] of [
    ['notes', refuses('scope', /運用者が運用設定で変更/)],
    ['other', refuses('scope', /登録したプロジェクト/)],
    ['constructor', refuses('scope')],
    ['broken', refuses('scope', /登録に不備/)],
  ] as const) {
    await assert.rejects(service.projectSettings(name), expected, name);
    await assert.rejects(service.editProject(name, editOf(), first), expected, name);
  }
  // A public repository could be read without the operator, but that permits nothing here.
  for (const permission of ['denied', 'anonymous'] as const) {
    state.permission = permission;
    await assert.rejects(service.projectSettings('stock'), refuses('scope', /git_access\.repositories/));
  }
  assert.deepEqual(calls, []);
});

test('a service that cannot reach the definitions says so', async () => {
  const { deps } = createWorld();
  const service = createProjectEditing({ ...deps, definitions: undefined });
  await assert.rejects(service.projectSettings('stock'), refuses('settings', /Git で直接変更/));
  await assert.rejects(service.editProject('stock', editOf(), first), refuses('settings'));
});

test('a check shows the destination, the texts for Git and the effects, and writes nothing', async () => {
  const { kept, made, service, state } = createWorld();
  state.impacts = [
    { kind: 'changed', message: '表示名が変わります' },
    { kind: 'loosened', target: 'web', message: '変更できる範囲が広がります' },
  ];
  const { change } = await service.editProject('stock', editOf(), first);
  assert.ok(change);
  assert.deepEqual([change.url, change.branch, change.body], [url, 'main', '表示名を直す']);
  assert.match(change.diff ?? '', /在庫管理/);
  assert.deepEqual(
    change.impacts.map(({ kind }) => kind),
    ['loosened', 'changed'],
  );
  assert.match(change.preview ?? '', /^[0-9a-f]{64}$/);
  assert.deepEqual([made, kept], [[], []]);
});

test('a confirmed change is sent once and keeps the person out of Git', async () => {
  const { calls, kept, made, service } = createWorld();
  const edit = await confirmed(service);
  const connection = { ...first, email: 'person@example.invalid' };
  const sent = await service.editProject('stock', edit, connection);
  const reference = (edit.preview ?? '').slice(0, 24);
  assert.deepEqual(sent, {
    proposal: { url: pull, state: 'open', digest: made[0].digest, reference, requested_by: [first] },
  });
  assert.deepEqual(kept, [
    {
      reference,
      project: 'stock',
      url,
      base: digest(start),
      digest: made[0].digest,
      reason: '表示名を直す',
      by: first,
      at: 1000,
    },
  ]);
  // The record names the definition, but it is no copy of it.
  assert.ok(!JSON.stringify(kept).includes('version: 1'));
  assert.ok(!JSON.stringify(made).includes(first.id));

  assert.deepEqual(await service.editProject('stock', edit, second), sent);
  assert.equal(calls.filter((call) => call === 'propose').length, 1);
  assert.deepEqual((await service.projectSettings('stock')).proposals, [sent.proposal]);
});

test('the same change has the same preview, whoever checks it', async () => {
  const { service } = createWorld();
  const { change } = await service.editProject('stock', editOf(), second);
  assert.equal(change?.preview, (await confirmed(service)).preview);
});

test('after a lost reply, the same call finds the pull request even if everything has moved on', async () => {
  const { calls, kept, made, service, state } = createWorld();
  const edit = await confirmed(service);
  state.loseReply = true;
  await assert.rejects(service.editProject('stock', edit, first), refuses('external', /確認できません/));
  // The change was merged, and the operator has withdrawn the permission since.
  state.texts = { ...start, project: changed };
  state.commit = 'e'.repeat(40);
  state.proposal = { fault: { code: 'forbidden', message: '許可がありません' } };
  made[0] = { ...made[0], state: 'applied' };
  const { proposal } = await service.editProject('stock', edit, first);
  assert.deepEqual([proposal?.url, proposal?.state, proposal?.requested_by], [pull, 'applied', [first]]);
  assert.equal(calls.filter((call) => call === 'propose').length, 1);
  assert.equal(kept.length, 1);
});

test('nothing is sent once anything that was confirmed has changed', async () => {
  const cases: Record<string, (world: ReturnType<typeof createWorld>) => void> = {
    definition: ({ state }) => (state.texts = { ...start, project: 'version: 1\nname: 別\n' }),
    effects: ({ state }) => (state.impacts = [{ kind: 'lost', message: '使えなくなります' }]),
    settings: ({ state }) => (state.revision = 2),
    'settings during the write': ({ state }) => (state.meanwhile = () => (state.revision = 2)),
    'registration during the write': ({ state }) =>
      (state.meanwhile = () => (state.config.registrations = { stock: 'https://github.com/example/other' })),
  };
  for (const [name, happen] of Object.entries(cases)) {
    const world = createWorld();
    const edit = await confirmed(world.service);
    happen(world);
    await assert.rejects(world.service.editProject('stock', edit, first), refuses('conflict'), name);
    assert.deepEqual(world.made, [], name);
  }
  const { made, service } = createWorld();
  const edit = await confirmed(service);
  for (const other of [{ reason: '別の理由' }, { files: { project: 'version: 1\nname: 別\n' } }]) {
    await assert.rejects(service.editProject('stock', { ...edit, ...other }, first), refuses('conflict'));
  }
  assert.deepEqual(made, []);
});

test('after an unrelated commit, the same input only has to be checked again', async () => {
  const { made, service, state } = createWorld();
  const edit = await confirmed(service);
  state.commit = 'e'.repeat(40);
  await assert.rejects(service.editProject('stock', edit, first), refuses('conflict', /確認し直して/));
  assert.deepEqual(made, []);
  const again = await confirmed(service);
  assert.notEqual(again.preview, edit.preview);
  assert.equal((await service.editProject('stock', again, first)).proposal?.url, pull);
});

test('an outdated or an empty change is explained', async () => {
  const { service } = createWorld();
  const outdated = editOf({ base: 'e'.repeat(64) });
  await assert.rejects(service.editProject('stock', outdated, first), refuses('conflict', /入力を残したまま/));
  const same = editOf({ files: { project: start.project } });
  await assert.rejects(service.editProject('stock', same, first), refuses('invalid', /変更はありません/));
});

test('without a permission, the difference is still available', async () => {
  const cases: [RegExp, (world: ReturnType<typeof createWorld>) => ProjectEditing][] = [
    [
      /git_access\.proposals/,
      ({ service, state }) => {
        state.proposal = { fault: { code: 'forbidden', message: 'git_access.proposals に追加してください' } };
        return service;
      },
    ],
    [
      /受付が止まります/,
      ({ service, state }) => {
        state.refusal = '規約を読めず、受付が止まります';
        return service;
      },
    ],
    [/記録を残せない/, ({ deps }) => createProjectEditing({ ...deps, proposalRecords: undefined })],
  ];
  for (const [expected, prepare] of cases) {
    const world = createWorld();
    const edit = await confirmed(world.service);
    const service = prepare(world);
    const { change } = await service.editProject('stock', editOf(), first);
    assert.match(change?.unwritable ?? '', expected);
    assert.deepEqual([typeof change?.diff, change?.preview], ['string', undefined]);
    await assert.rejects(service.editProject('stock', edit, first), refuses('scope', expected));
    assert.deepEqual([world.made, world.kept], [[], []]);
  }
});

test('a person who is not identified cannot send a change', async () => {
  const { made, service } = createWorld();
  const edit = await confirmed(service);
  for (const by of [
    { ...first, id: '' },
    { ...first, source: '' },
  ]) {
    await assert.rejects(service.editProject('stock', edit, by), refuses('invalid', /操作した人/));
  }
  assert.deepEqual(made, []);
});

test('a definition with an error can be repaired, but a credential in it is not shown', async () => {
  const { service, state } = createWorld();
  const leak = 'version: 1\nname: 在庫\ntoken: synthetic\n';
  state.texts = { ...start, project: leak };
  const shown = await service.projectSettings('stock');
  assert.deepEqual(shown.files, { repositories: start.repositories });
  assert.match(shown.withheld?.project ?? '', /原文を表示しません/);

  const { change } = await service.editProject('stock', editOf({ base: shown.digest }), first);
  assert.ok(change);
  assert.ok(!('diff' in change));
  assert.deepEqual(change.concealed?.files, { project: changed });
  assert.match(change.preview ?? '', /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify([shown, change]).includes('synthetic'));

  // A change of the other file has a difference without it.
  const other = editOf({ base: shown.digest, files: { repositories: 'repositories:\n  web: {}\n' } });
  assert.equal((await service.editProject('stock', other, first)).change?.concealed, undefined);
});

test('an earlier version can remove a file, but it cannot bring a credential back', async () => {
  const { history, made, service } = createWorld();
  const restore = editOf({ files: undefined, restore: older });
  const edit = await confirmed(service, restore);
  assert.equal((await service.editProject('stock', edit, first)).proposal?.url, pull);
  assert.equal(made[0].digest, digest({ project: start.project }));

  history.set(older, { project: 'token: synthetic\n' });
  const reason = 'もう一度戻す';
  await assert.rejects(
    service.editProject('stock', { ...restore, reason }, first),
    (error) => error instanceof Error && /戻せません/.test(error.message) && !/synthetic/.test(error.message),
  );
});

test('a person is only named for what they have confirmed', async () => {
  const { made, service } = createWorld();
  const edit = await confirmed(service);
  await service.editProject('stock', edit, first);
  // Somebody else has put other content on a branch of the same name.
  made[0] = { ...made[0], digest: 'f'.repeat(64) };
  const { proposals } = await service.projectSettings('stock');
  assert.deepEqual([proposals.length, proposals[0].requested_by], [1, undefined]);
  // They have asked for the original, so the pull request can still be followed.
  assert.deepEqual(proposals[0].altered, { requested_by: [first] });
});

test('an altered pull request belongs here only with a record or the commit of a proposal', async () => {
  const { calls, kept, made, service } = createWorld();
  const edit = await confirmed(service);
  await service.editProject('stock', edit, first);
  const shown = async () => (await service.projectSettings('stock')).proposals.map(({ altered }) => altered);
  for (const altered of ['extended', 'replaced'] as const) {
    made[0] = { ...made[0], altered };
    assert.deepEqual(await shown(), [{ requested_by: [first] }]);
    const { proposal } = await service.editProject('stock', edit, second);
    assert.deepEqual([proposal?.altered, proposal?.requested_by], [{ requested_by: [first] }, undefined]);
  }

  kept.length = 0;
  assert.deepEqual(await shown(), []);
  const refused = refuses('scope', /pull\/7: .*記録もありません/);
  await assert.rejects(service.editProject('stock', edit, first), refused);
  made[0] = { ...made[0], altered: 'extended' };
  assert.deepEqual(await shown(), [{}]);
  // It can be listed, but nothing tells whether this input has led to it.
  await assert.rejects(service.editProject('stock', edit, first), refused);
  assert.equal(calls.filter((call) => call === 'propose').length, 1);
});

test('an input that was edited after its pull request is refused and never passes for sent', async () => {
  const { calls, kept, made, service } = createWorld();
  const edit = await confirmed(service);
  const { proposal } = await service.editProject('stock', edit, first);
  const [sent] = made;
  for (const altered of [undefined, 'extended', 'replaced'] as const) {
    made[0] = { ...sent, altered };
    for (const other of [
      { files: { project: 'version: 1\nname: 別\n' } },
      { files: { ...edit.files, repositories: 'repositories:\n  web: {}\n' } },
      { reason: '別の理由' },
      { base: 'e'.repeat(64) },
    ]) {
      const attempt = service.editProject('stock', { ...edit, ...other }, first);
      await assert.rejects(attempt, refuses('conflict', /pull\/7: .*送っていません/), JSON.stringify(other));
    }
  }
  // The confirmed input still leads to its pull request, and nobody has altered that one.
  made[0] = sent;
  assert.deepEqual(await service.editProject('stock', edit, first), { proposal });
  assert.equal(proposal?.altered, undefined);
  assert.deepEqual([calls.filter((call) => call === 'propose').length, kept.length], [1, 1]);
});

test('a person is only named in the repository that they have confirmed', async () => {
  const { kept, service } = createWorld();
  const edit = await confirmed(service);
  await service.editProject('stock', edit, first);
  const [record] = kept;
  const people = async () => [
    (await service.projectSettings('stock')).proposals[0].requested_by,
    (await service.editProject('stock', edit, second)).proposal?.requested_by,
  ];
  // Somebody has copied the branch with its content from the repository of another project.
  kept[0] = { ...record, project: 'other', url: 'https://github.com/example/other-context.git' };
  assert.deepEqual(await people(), [undefined, undefined]);
  // Since then, the operator has registered the same repository in another way.
  kept[0] = { ...record, project: 'before', url: url.replace(/\.git$/, '') };
  assert.deepEqual(await people(), [[first], [first]]);
});
