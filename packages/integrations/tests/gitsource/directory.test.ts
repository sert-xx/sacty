import assert from 'node:assert/strict';
import { access, chmod, link, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import type { GitSource } from '../../src/gitsource.js';
import { commit, failsWith, git, lfsPointer, session, setVariable, temporary } from './support.js';

async function write(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

async function names(source: GitSource, directory: string): Promise<string[]> {
  return (await source.list(directory, { recursive: true })).map(({ path }) => path);
}

test('current content includes what Git does not know', async (t) => {
  const home = await temporary(t);
  setVariable(t, 'HOME', home);
  await write(home, { 'rules/rules.md': 'draft', 'rules/skills/a/run.sh': 'run' });
  git(join(home, 'rules'), ['init', '-q', '--template=']);
  await chmod(join(home, 'rules/skills/a/run.sh'), 0o755);
  await symlink('rules.md', join(home, 'rules/link.md'));
  await link(join(home, 'rules/rules.md'), join(home, 'rules/second.md'));

  await session(
    async (sources) => {
      const source = await sources.open({ repository: '~/rules' });
      assert.deepEqual(await names(source, '.'), ['link.md', 'rules.md', 'second.md', 'skills/a/run.sh']);
      const [run] = await source.list('skills/a');
      const [file] = await source.read([run]);
      assert.deepEqual([Buffer.from(file.data).toString(), file.executable], ['run', true]);
      // The same file stays the same for the whole session.
      await writeFile(join(home, 'rules/skills/a/run.sh'), 'changed');
      const again = await sources.open({ repository: join(home, 'rules') });
      assert.equal(Buffer.from((await again.read([run]))[0].data).toString(), 'run');

      assert.equal(await source.locate('.git/config'), undefined);
      assert.equal((await source.locate('link.md/x'))?.kind, 'link');
      await assert.rejects(source.read([{ path: 'link.md', kind: 'link' }]), failsWith('link'));
      await assert.rejects(source.read([{ path: 'link.md', kind: 'file' }]), failsWith('unreadable'));
      await assert.rejects(source.read([{ path: 'second.md', kind: 'file' }]), failsWith('unreadable'));
      // Current content may name another place on this host.
      await sources.open({ repository: '~/rules/skills' }, source);
    },
    { directories: ['~/rules'] },
  );
});

test('a pointer of Git LFS is not content here either', async (t) => {
  const root = await temporary(t);
  await write(root, { 'image.png': lfsPointer });
  await session(
    async (sources) => {
      const source = await sources.open({ repository: root });
      const entries = await source.list('.');
      // The answer depends on the caller, not on who read the file first.
      assert.equal((await source.read(entries, { pointers: true }))[0].pointer, true);
      await assert.rejects(source.read(entries), failsWith('unreadable', 'image.png: Git LFS'));
    },
    { directories: [root] },
  );
});

test('only permitted directories are opened, and errors do not reveal others', async (t) => {
  const root = await temporary(t);
  await write(root, { 'open/a.md': 'a', 'private/b.md': 'b', 'open-too/c.md': 'c' });
  await symlink(join(root, 'private'), join(root, 'open/escape'));
  await session(
    async (sources) => {
      await sources.open({ repository: join(root, 'open') });
      for (const path of ['private', 'missing', 'open-too', 'open/escape', 'open/../private']) {
        await assert.rejects(
          sources.open({ repository: `${root}/${path}` }),
          (error) => failsWith('denied')(error) && !String(error).includes(root),
          path,
        );
      }
      for (const path of ['open/missing', 'open/a.md']) {
        await assert.rejects(sources.open({ repository: join(root, path) }), failsWith('missing'), path);
      }
    },
    { directories: [join(root, 'open')] },
  );
  await session((sources) => assert.rejects(sources.open({ repository: root }), failsWith('denied')));
});

test('a submodule that was not initialized is reported, also if it is nested', async (t) => {
  const root = await temporary(t);
  const inner = join(root, 'skills/shared');
  await write(root, { 'rules.md': 'text', 'skills/shared/x/SKILL.md': 'x' });
  await mkdir(join(root, 'vendor/app'), { recursive: true });
  await mkdir(join(inner, 'deep'));
  const oid = '1'.repeat(40);
  const register = (dir: string, paths: readonly string[]): void => {
    git(dir, ['init', '-q', '--template=']);
    const rows = paths.map((path) => `160000 ${oid}\t${path}\0`);
    git(dir, ['update-index', '-z', '--index-info'], rows.join(''));
  };
  register(root, ['skills/shared', 'vendor/app']);

  await session(
    async (sources) => {
      const source = await sources.open({ repository: root });
      await assert.rejects(names(source, 'skills'), failsWith('uninitialized', 'skills/shared'));
      register(inner, ['deep']);
      await assert.rejects(names(source, 'skills'), failsWith('uninitialized', 'skills/shared/deep'));
      git(join(inner, 'deep'), ['init', '-q', '--template=']);
      // The other submodule is still missing, but nobody asked for it.
      assert.deepEqual(await names(source, 'skills'), ['skills/shared/x/SKILL.md']);
      assert.equal((await source.list('.')).length, 3);
      await assert.rejects(names(source, 'vendor/app'), failsWith('uninitialized', 'vendor/app'));
      await assert.rejects(source.locate('vendor/app/org'), failsWith('uninitialized', 'vendor/app'));
    },
    { directories: [root] },
  );
});

test('a reference selects committed content of a local repository', async (t) => {
  const root = await temporary(t);
  git(root, ['init', '-q', '--template=', '--initial-branch=main']);
  const modules = '[submodule "x"]\n\tpath = x\n\turl = ../x.git\n';
  const head = commit(root, [
    ['100644', '.gitmodules', modules],
    ['100644', 'org/rules.md', 'committed'],
    ['160000', 'x', '1'.repeat(40)],
  ]);
  git(root, ['tag', 'v1']);
  await write(root, { 'org/rules.md': 'draft' });

  await session(
    async (sources) => {
      const read = async (source: GitSource): Promise<string> => {
        const [file] = await source.read(await source.list('org'));
        return Buffer.from(file.data).toString();
      };
      const fixed = await sources.open({ repository: root, ref: 'v1' });
      assert.deepEqual(fixed.origin, { kind: 'repository', path: root, commit: head, ref: 'refs/tags/v1' });
      assert.equal(await read(fixed), 'committed');
      commit(root, [['100644', 'org/rules.md', 'later']]);
      assert.equal(await read(await sources.open({ repository: root, commit: head })), 'committed');
      assert.equal(await read(await sources.open({ repository: root, ref: 'main' })), 'later');
      assert.equal(await read(await sources.open({ repository: root })), 'draft');

      const entry = (await fixed.locate('x')) ?? assert.fail();
      await assert.rejects(fixed.submodule(entry), failsWith('local', 'x'));
      await assert.rejects(sources.open({ repository: root }, fixed), failsWith('local'));
      await assert.rejects(sources.open({ repository: root, ref: 'missing' }), failsWith('version'));
      // Git would accept it, but then read the whole repository around it.
      await assert.rejects(sources.open({ repository: join(root, 'org'), ref: 'v1' }), failsWith('repository'));
    },
    { directories: [root] },
  );
});

test('the settings of a local repository cannot start a program', async (t) => {
  const root = await temporary(t);
  const marker = join(await temporary(t), 'started');
  git(root, ['init', '-q', '--template=', '--initial-branch=main']);
  commit(root, [['100644', 'a.md', 'text']]);
  await write(root, { 'a.md': 'text' });
  git(root, ['config', 'core.fsmonitor', `touch '${marker}'; false`]);
  await session(
    async (sources) => {
      for (const ref of [undefined, 'main']) {
        const source = await sources.open({ repository: root, ref });
        const files = await source.read(await source.list('.', { recursive: true }));
        assert.deepEqual(
          files.map(({ path }) => path),
          ['a.md'],
        );
      }
    },
    { directories: [root] },
  );
  await assert.rejects(access(marker), { code: 'ENOENT' });
});
