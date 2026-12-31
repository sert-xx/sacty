import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ProjectChange, ProjectEdit, SettingsProposal } from '@sacty/contracts/project-edit';

import { createWorld, person, repository, url } from './definitions/support.js';
import type { World } from './definitions/support.js';
import { git } from './gitsource/support.js';

const project = 'version: 1\nname: 在庫\ncontext: {format: sacty-v1}\n';
const renamed = project.replace('在庫', '在庫管理');
const repositories = `repositories:
  web: {repository: "https://github.com/${repository}", branch: main, allowed_paths: [src], checks: [[node, --test]]}
`;
const start = {
  'sacty.project.yaml': project,
  'repositories.yaml': repositories,
  'rules.md': '在庫数は推測しない\n',
};

/** Shows the definition and checks a change of it, as a person does before confirming. */
async function check(
  { service }: World,
  changes: Partial<ProjectEdit>,
): Promise<{ change: ProjectChange; edit: ProjectEdit }> {
  const { digest: base } = await service.projectSettings('stock');
  const edit: ProjectEdit = { base, reason: '表示名を直す', ...changes };
  const { change } = await service.editProject('stock', edit, person);
  assert.ok(change);
  const { preview } = change;
  return { change, edit: preview === undefined ? edit : { ...edit, preview } };
}

async function send({ service }: World, edit: ProjectEdit): Promise<SettingsProposal> {
  assert.ok(edit.preview);
  const { proposal } = await service.editProject('stock', edit, person);
  assert.ok(proposal);
  return proposal;
}

test('one edit becomes one draft pull request, and Git alone tells what is in force', async (t) => {
  const world = await createWorld(t);
  const { github, records, service } = world;
  github.commit(start, '登録');
  const others = { ...start, 'notes.md': '無関係\n' };
  const head = github.commit(others, '設定以外の変更');
  const { change, edit } = await check(world, { files: { project: renamed } });
  assert.deepEqual([change.url, change.branch, change.commit], [url, 'main', head]);
  assert.match(change.diff ?? '', /^\+name: 在庫管理$/m);
  assert.deepEqual([github.writes, records], [[], []]);

  const sent = await send(world, edit);
  const address = `https://github.com/${repository}/pull/7`;
  assert.deepEqual([sent.url, sent.state, sent.digest], [address, 'open', change.digest]);
  const [pull] = github.pulls;
  assert.deepEqual([pull.draft, pull.target, pull.title, pull.body], [true, 'main', change.title, change.body]);
  assert.deepEqual(github.files(pull.branch), { ...others, 'sacty.project.yaml': renamed });
  assert.equal(git(github.dir, ['rev-parse', `${pull.branch}^`]), head);
  const visible = JSON.stringify([pull, git(github.dir, ['log', '-1', '--format=fuller', pull.branch])]);
  for (const value of [person.id, person.name]) assert.ok(!visible.includes(value), value);

  // Neither an unrelated push nor the merge makes a repeated call lead to anything else.
  github.commit({ ...others, 'notes.md': '更新\n' }, '別の変更');
  assert.deepEqual(await send(world, edit), sent);
  github.merge();
  const applied = { ...sent, state: 'applied' };
  assert.deepEqual(await send(world, edit), applied);
  const merged = await service.projectSettings('stock');
  assert.deepEqual([merged.digest, merged.files.project], [change.digest, renamed]);
  assert.deepEqual(merged.proposals, [applied]);
  assert.deepEqual(
    merged.history.map(({ title }) => title),
    ['Merge pull request #7', '登録'],
  );

  github.commit(start, '元に戻す');
  assert.equal((await send(world, edit)).state, 'differs');
  assert.deepEqual([github.pulls.length, records.length], [1, 1]);
});

test('a lost reply, a double click or a closed pull request never leads to a second one', async (t) => {
  const world = await createWorld(t);
  const { github, service } = world;
  github.commit(start, '登録');
  const { edit } = await check(world, { files: { project: renamed } });
  github.lost.add('commits');
  await assert.rejects(send(world, edit), { code: 'external' });
  assert.equal(github.pulls.length, 0);

  github.lost.clear();
  for (const step of ['refs', 'pulls']) github.lost.add(step);
  const [sent, second] = await Promise.all([send(world, edit), send(world, edit)]);
  assert.deepEqual([sent.state, second], ['open', sent]);

  github.close();
  const closed = { ...sent, state: 'closed' };
  assert.deepEqual(await send(world, edit), closed);
  assert.deepEqual((await service.projectSettings('stock')).proposals, [closed]);
  assert.equal(github.pulls.length, 1);
});

test('a pull request with other content stays visible and is never taken for the confirmed change', async (t) => {
  const world = await createWorld(t);
  const { github, service } = world;
  const base = github.commit(start, '登録');
  const { change, edit } = await check(world, { files: { project: renamed } });
  const sent = await send(world, edit);
  const written = github.writes.length;
  const { branch } = github.pulls[0];
  const proposed = { ...start, 'sacty.project.yaml': renamed };
  const listed = async () => (await service.projectSettings('stock')).proposals;

  // Nobody has confirmed any of these, but it is known who has asked for the original.
  const { digest, requested_by, ...place } = sent;
  const altered = { ...place, altered: { requested_by } };
  const replace = (files: Record<string, string>) => github.commit(files, change.title, branch, base);
  replace({ ...start, 'sacty.project.yaml': project.replace('在庫', '別') });
  const [{ digest: other, ...rest }] = await listed();
  assert.notEqual(other, digest);
  assert.deepEqual(rest, altered);
  assert.deepEqual(await send(world, edit), { ...altered, digest: other });

  const same = { ...altered, digest };
  replace({ ...proposed, 'extra.txt': '混入\n' });
  assert.deepEqual([await send(world, edit), await listed()], [same, [same]]);
  replace(proposed);
  github.commit(proposed, '手直し', branch);
  assert.deepEqual([await send(world, edit), await listed()], [same, [same]]);
  // It is no definition any more, so there is nothing to compare with.
  replace({ ...start, 'sacty.project.yaml': '#'.repeat(512 * 1024 + 1) });
  assert.deepEqual([await send(world, edit), await listed()], [altered, [altered]]);

  replace(proposed);
  github.commit({ ...start, 'repositories.yaml': 'repositories: {}\n' }, '対象を外す');
  const outdated = { ...sent, state: 'outdated' };
  assert.deepEqual([await send(world, edit), await listed()], [outdated, [outdated]]);
  assert.deepEqual([github.pulls.length, github.writes.length], [1, written]);
});

test('a pull request whose branch was updated can be followed until its merge', async (t) => {
  const world = await createWorld(t);
  const { github, service } = world;
  github.commit(start, '登録');
  const { edit } = await check(world, { files: { project: renamed } });
  const { requested_by, ...sent } = await send(world, edit);
  github.commit({ ...start, 'notes.md': '無関係\n' }, '別の変更');
  github.update();
  const altered = { ...sent, altered: { requested_by } };
  const listed = async () => (await service.projectSettings('stock')).proposals;
  assert.deepEqual([await listed(), await send(world, edit)], [[altered], altered]);

  github.merge();
  const applied = { ...altered, state: 'applied' };
  assert.deepEqual([await listed(), await send(world, edit)], [[applied], applied]);
  assert.equal(github.pulls.length, 1);
});

test('a correction that is titled like a proposal keeps it open and does not hide that it was altered', async (t) => {
  const world = await createWorld(t);
  const { github, records, service } = world;
  github.commit(start, '登録');
  const { change, edit } = await check(world, { files: { project: renamed } });
  const { requested_by, ...sent } = await send(world, edit);
  const { branch } = github.pulls[0];
  const listed = async () => (await service.projectSettings('stock')).proposals;
  for (const [name, title] of [
    ['在庫一覧', 'chore: プロジェクトの設定を修正'],
    ['在庫台帳', change.title],
  ]) {
    github.commit({ ...start, 'sacty.project.yaml': project.replace('在庫', name) }, title, branch);
    const [found] = await listed();
    assert.notEqual(found.digest, sent.digest, title);
    // The definition is still the one that the proposal was made for, so nobody has to make another one.
    const altered = { ...sent, digest: found.digest, altered: { requested_by } };
    assert.deepEqual([found, await send(world, edit)], [altered, altered], title);
    const kept = records.splice(0);
    assert.deepEqual(await listed(), [{ ...altered, altered: {} }], title);
    records.push(...kept);
  }
  github.merge();
  records.length = 0;
  assert.deepEqual(
    (await listed()).map(({ altered, state }) => [state, altered]),
    [['applied', {}]],
  );
});

test('a proposal on top of an earlier one in the default branch is not taken for its correction', async (t) => {
  const world = await createWorld(t);
  const { github, records, service } = world;
  github.commit(start, '登録');
  // A merge without a merge commit leaves the commit of the proposal itself there.
  github.commit({ ...start, 'sacty.project.yaml': renamed }, 'chore: プロジェクトの設定を変更');
  const { edit } = await check(world, { files: { project: project.replace('在庫', '在庫一覧') } });
  const { requested_by, ...sent } = await send(world, edit);
  const listed = async () => (await service.projectSettings('stock')).proposals;
  assert.deepEqual(await listed(), [{ ...sent, requested_by }]);
  records.length = 0;
  assert.deepEqual(await listed(), [sent]);
  github.commit(start, '元に戻す');
  assert.deepEqual(await listed(), [{ ...sent, state: 'outdated' }]);
});

test('an input that was edited after its pull request is refused, whatever has become of that', async (t) => {
  const world = await createWorld(t);
  const { github } = world;
  const first = github.commit(start, '登録');
  const { edit } = await check(world, { files: { project: renamed } });
  const sent = await send(world, edit);
  const written = github.writes.length;
  const refused = { code: 'conflict', message: /pull\/7: .*送っていません/ };
  const refuseOthers = async (): Promise<void> => {
    for (const other of [
      { files: { project: project.replace('在庫', '別') } },
      { files: { project: renamed, repositories: 'repositories: {}\n' } },
      { files: undefined, restore: first },
      { reason: '別の理由' },
      { base: 'f'.repeat(64) },
    ]) {
      await assert.rejects(send(world, { ...edit, ...other }), refused, JSON.stringify(other));
    }
  };
  await refuseOthers();
  // Nobody has altered the pull request, so the confirmed input still leads to it as it was.
  assert.deepEqual(await send(world, edit), sent);
  github.commit({ ...start, 'notes.md': '無関係\n' }, '別の変更');
  github.update();
  await refuseOthers();
  github.merge();
  await refuseOthers();
  assert.deepEqual([github.pulls.length, github.writes.length], [1, written]);
});

// The guide describes both cases, because the reply alone does not tell that the input was not sent.
test('an edited input that cannot be compared leads to the earlier pull request and is not sent', async (t) => {
  const world = await createWorld(t);
  const { github, records } = world;
  github.commit(start, '登録');
  const { edit } = await check(world, { files: { project: renamed } });
  const { requested_by, ...sent } = await send(world, edit);
  const written = github.writes.length;
  const other = { ...edit, files: { project: project.replace('在庫', '別') } };

  // Only the record has the reason, and another installation has none.
  const kept = records.splice(0);
  assert.deepEqual(await send(world, { ...edit, reason: '別の理由' }), sent);
  await assert.rejects(send(world, other), { code: 'scope' });
  records.push(...kept);

  // The version that the edit was made for is too far below the latest commit.
  const { branch } = github.pulls[0];
  for (const step of [1, 2, 3, 4, 5, 6]) {
    await assert.rejects(send(world, other), { code: 'conflict' }, `${step}`);
    github.commit({ ...start, 'sacty.project.yaml': renamed }, `手直し ${step}`, branch);
  }
  assert.deepEqual(await send(world, other), { ...sent, altered: { requested_by } });
  assert.deepEqual([github.pulls.length, github.writes.length], [1, written]);
});

test('without a record, only a branch that still has a proposal is shown, and nobody is named', async (t) => {
  const world = await createWorld(t);
  const { github, records, service } = world;
  const base = github.commit(start, '登録');
  const { edit } = await check(world, { files: { project: renamed } });
  const { digest, reference, state, url: address } = await send(world, edit);
  const { branch } = github.pulls[0];
  const listed = async () => (await service.projectSettings('stock')).proposals;
  // Another installation has other records, but it reads the same repository.
  records.length = 0;
  github.commit({ ...start, 'sacty.project.yaml': renamed, 'notes.md': '手直し\n' }, '手直し', branch);
  assert.deepEqual(await listed(), [{ url: address, state, digest, reference, altered: {} }]);

  github.commit({ ...start, 'notes.md': '無関係\n' }, '別の作業', branch, base);
  assert.deepEqual(await listed(), []);
  const refused = { code: 'scope', message: /pull\/7: .*何も書き込んでいません/ };
  await assert.rejects(send(world, edit), refused);
  assert.deepEqual([github.pulls.length, records], [1, []]);
});

test('without the permission, the difference is exact and GitHub is never asked', async (t) => {
  const { definitions, github, records, service, source } = await createWorld(t, {});
  const head = github.commit(start, '登録');
  const shown = await service.projectSettings('stock');
  assert.match(shown.unwritable ?? '', /git_access\.proposals/);
  const files = { project: renamed, repositories: 'repositories: {}\n' };
  const edit: ProjectEdit = { base: shown.digest, files, reason: '対象を外す' };
  const { change } = await service.editProject('stock', edit, person);
  assert.match(change?.unwritable ?? '', /git_access\.proposals/);
  assert.equal(change?.preview, undefined);

  // The editor of the project can apply it in the real repository.
  git(github.dir, ['read-tree', head]);
  git(github.dir, ['apply', '--cached', '-'], change?.diff);
  assert.deepEqual(github.files(git(github.dir, ['write-tree'])), {
    ...start,
    'sacty.project.yaml': files.project,
    'repositories.yaml': files.repositories,
  });

  const prepared = await definitions.prepare(source, edit);
  assert.ok(prepared.fault === undefined);
  const refused = definitions.propose(source, prepared, 'a'.repeat(24), async () => {});
  await assert.rejects(refused, /git_access\.proposals/);
  assert.deepEqual([github.calls, records], [[], []]);
});

test('a repository that may not be read is not contacted for its definition either', async (t) => {
  const access = { repositories: ['https://github.com/example/other'], proposals: [url] };
  const { definitions, server, source } = await createWorld(t, access);
  assert.equal((await definitions.read(source)).fault?.code, 'forbidden');
  assert.deepEqual(await server.connections(), []);
});

test('only a version from the history can be restored, and a file that it lacks is removed', async (t) => {
  const world = await createWorld(t);
  const { github, service } = world;
  const alone = { 'sacty.project.yaml': project, 'rules.md': start['rules.md'] };
  const current = { ...start, 'sacty.project.yaml': renamed };
  const first = github.commit(alone, '登録');
  const second = github.commit(current, '対象を\u001b[2J加える');
  const unrelated = github.commit({ ...current, 'notes.md': '無関係\n' }, '設定以外の変更');
  const unreviewed = github.commit({ ...alone, 'sacty.project.yaml': renamed }, '未承認', 'feature', first);

  const { digest: base, history } = await service.projectSettings('stock');
  assert.deepEqual(
    history.map(({ commit, title }) => [commit, title]),
    [
      [second, '対象を [2J加える'],
      [first, '登録'],
    ],
  );
  for (const restore of [unrelated, unreviewed]) {
    const refused = { code: 'scope', message: /設定の履歴にありません/ };
    await assert.rejects(service.editProject('stock', { base, restore, reason: '戻す' }, person), refused);
  }

  const { change, edit } = await check(world, { restore: first, reason: '最初の設定に戻す' });
  assert.match(change.diff ?? '', /^deleted file mode/m);
  assert.ok(change.impacts.some(({ kind, target }) => kind === 'lost' && target === 'web'));
  const sent = await send(world, edit);
  assert.deepEqual(github.files(github.pulls[0].branch), { ...alone, 'notes.md': '無関係\n' });
  github.merge();
  assert.deepEqual(await send(world, edit), { ...sent, state: 'applied' });
});

test('two broken files are corrected one after the other, but none is broken further', async (t) => {
  const world = await createWorld(t);
  const { github, service } = world;
  const broken = { project: 'version: 2\n', repositories: 'targets: {}\n' };
  github.commit(
    { ...start, 'sacty.project.yaml': broken.project, 'repositories.yaml': broken.repositories },
    '壊れた設定',
  );
  const shown = await service.projectSettings('stock');
  assert.match(shown.definition_fault?.message ?? '', /sacty\.project\.yaml/);
  assert.deepEqual([shown.files, shown.history.length], [broken, 1]);

  const first = await check(world, { files: { project } });
  const [effect] = first.change.impacts;
  assert.equal(effect.needs, 'editor');
  assert.match(effect.message, /まだ使えません.*repositories\.yaml/);
  await send(world, first.edit);
  github.merge();
  const second = await check(world, { files: { repositories }, reason: '対象を直す' });
  await send(world, second.edit);
  github.merge();
  assert.equal((await service.projectSettings('stock')).definition_fault, undefined);

  const unreadable = check(world, { files: { project: 'version: 3\nname: synthetic\n' } });
  await assert.rejects(unreadable, (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /変更後の sacty\.project\.yaml/);
    return !error.message.includes('synthetic');
  });
});

test('a file with an old error is not brought into use while the project works without it', async (t) => {
  const world = await createWorld(t);
  world.github.commit({ 'rules.md': start['rules.md'], 'repositories.yaml': 'targets: {}\n' }, '登録');
  assert.equal((await world.service.projectSettings('stock')).definition_fault, undefined);
  const { change } = await check(world, { files: { project } });
  assert.match(change.unwritable ?? '', /提案できません.*repositories\.yaml/);
  assert.equal(change.preview, undefined);
  // Both files in one change stop nothing.
  const both = await check(world, { files: { project, repositories } });
  assert.deepEqual([both.change.unwritable, typeof both.change.preview], [undefined, 'string']);
});

test('the effects are shown, and a change that stops a target can only be compared', async (t) => {
  const world = await createWorld(t);
  world.github.commit(start, '登録');
  const wide = repositories.replace(', allowed_paths: [src]', '');
  const { change } = await check(world, { files: { repositories: wide }, reason: '範囲を広げる' });
  assert.ok(change.impacts.some(({ kind, target }) => kind === 'loosened' && target === 'web'));
  assert.ok(change.preview);
  for (const { message } of change.impacts) assert.ok(!change.body.includes(message), message);

  const elsewhere = repositories.replace(repository, 'elsewhere/app');
  const stopped = await check(world, { files: { repositories: elsewhere }, reason: '対象を移す' });
  assert.equal(typeof stopped.change.unwritable, 'string');
  assert.match(stopped.change.diff ?? '', /elsewhere\/app/);
  assert.equal(stopped.change.preview, undefined);
});

test('nothing is written once the permission, the repository or the branch has changed', async (t) => {
  const { definitions, github, source } = await createWorld(t);
  const head = github.commit(start, '登録');
  const shown = await definitions.read(source);
  assert.ok(shown.fault === undefined);
  const edit: ProjectEdit = { base: shown.digest, files: { project: renamed }, reason: '表示名を直す' };
  const prepared = await definitions.prepare(source, edit);
  assert.ok(prepared.fault === undefined);
  const attempt = (permit = async (): Promise<void> => {}) =>
    definitions.propose(source, prepared, 'a'.repeat(24), permit);

  const withdrawn = (): Promise<void> => Promise.reject(new Error('許可を取り消しました'));
  await assert.rejects(attempt(withdrawn), /許可を取り消しました/);
  github.fullName = 'example/renamed';
  await assert.rejects(attempt(), /PR を確認できません/);
  github.fullName = repository;

  git(github.dir, ['update-ref', 'refs/heads/trunk', head]);
  git(github.dir, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
  await assert.rejects(attempt(), { code: 'conflict' });
  git(github.dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  github.commit({ ...start, 'notes.md': '無関係\n' }, '別の変更');
  await assert.rejects(attempt(), { code: 'conflict' });
  assert.deepEqual([github.writes, github.pulls], [[], []]);
});

test('while GitHub does not answer, the definition is still shown and the change can be sent later', async (t) => {
  const world = await createWorld(t);
  const { github, service } = world;
  github.commit(start, '登録');
  const { edit } = await check(world, { files: { project: renamed } });
  github.down = true;
  const shown = await service.projectSettings('stock');
  assert.deepEqual([shown.files.project, shown.proposals], [project, []]);
  assert.match(shown.unwritable ?? '', /PR を確認できない/);
  await assert.rejects(send(world, edit), { code: 'external', message: /同じ内容でもう一度/ });
  github.down = false;
  assert.equal((await send(world, edit)).state, 'open');
  assert.equal(github.pulls.length, 1);
});
