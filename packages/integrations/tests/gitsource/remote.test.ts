import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { test } from 'node:test';

import { parseGitUrl } from '@sacty/config/git-url';

import type { GitSource } from '../../src/gitsource.js';
import { remoteEnvironment } from '../../src/gitsource/client.js';
import { commit, failsWith, git, lfsPointer, serve, session, temporary } from './support.js';

const host = 'git@git.example.invalid';

async function texts(source: GitSource, directory: string): Promise<Record<string, string>> {
  const files = await source.read(await source.list(directory, { recursive: true }));
  return Object.fromEntries(files.map(({ path, data }) => [path, Buffer.from(data).toString()]));
}

test('a reference is a branch before a tag, and none is the default branch', async (t) => {
  const server = await serve(t);
  const dir = await server.create('team/app.git', 'trunk');
  const head = commit(dir, [['100644', 'a.md', 'trunk']], 'trunk');
  const branch = commit(dir, [['100644', 'a.md', 'branch']], 'v1');
  git(dir, ['tag', 'v1', head]);
  git(dir, ['tag', '-a', '-m', 'fixture', 'v2', branch]);

  await session(async (sources) => {
    const origin = async (ref?: string) => {
      const opened = await sources.open({ repository: `${host}:team/app.git`, ref });
      assert.ok(opened.origin.kind === 'remote');
      return [opened.origin.commit, opened.origin.ref];
    };
    assert.deepEqual(await origin(), [head, 'refs/heads/trunk']);
    assert.deepEqual(await origin('v1'), [branch, 'refs/heads/v1']);
    assert.deepEqual(await origin('refs/tags/v1'), [head, 'refs/tags/v1']);
    assert.deepEqual(await origin('v2'), [branch, 'refs/tags/v2']);
    // A commit is not a name.
    for (const ref of ['missing', head]) await assert.rejects(origin(ref), failsWith('version'), ref);
    for (const ref of ['', '-option', 'a..b', 'refs/notes/x', 'a b', 'v*']) {
      await assert.rejects(origin(ref), failsWith('invalid'), ref);
    }
  });
});

test('one session keeps its commits, and a fixed commit outlives its branch', async (t) => {
  const server = await serve(t);
  const dir = await server.create('app.git');
  const first = commit(dir, [['100644', 'a.md', 'first']]);
  const repository = `${host}:app.git`;
  let second = '';
  await session(async (sources) => {
    await sources.open({ repository });
    second = commit(dir, [['100644', 'a.md', 'second']]);
    // Also under its own name, which was not used before.
    for (const ref of [undefined, 'main', 'refs/heads/main']) {
      assert.deepEqual(await texts(await sources.open({ repository, ref }), '.'), { 'a.md': 'first' });
    }
  });
  await session(async (sources) => {
    assert.deepEqual(await texts(await sources.open({ repository }), '.'), { 'a.md': 'second' });
    const fixed = await sources.open({ repository, commit: first });
    assert.deepEqual(await texts(fixed, '.'), { 'a.md': 'first' });
    for (const missing of ['0'.repeat(39) + '1', 'main', second.slice(0, 7)]) {
      await assert.rejects(sources.open({ repository, commit: missing }), failsWith('version'), missing);
    }
  });
});

test('content arrives unchanged, with its mode and in one transfer', async (t) => {
  const server = await serve(t);
  const dir = await server.create('app.git');
  const image = Uint8Array.from([0, 255, 10, 13, 0]);
  commit(dir, [
    ['100644', 'repositories.yaml', 'repositories: {}\n'],
    ['100644', 'sacty.project.yaml', 'version: 1\n'],
    ['100755', 'skills/在庫/scripts/count.sh', '#!/bin/sh\n'],
    ['100644', 'skills/在庫/empty.txt', ''],
    ['100644', 'skills/在庫/image.png', image],
    ['100644', 'skills/在庫/same.png', image],
    ['120000', 'skills/latest', '在庫'],
  ]);
  await session(async (sources) => {
    const source = await sources.open({ repository: `${host}:app.git` });
    const root = await source.list('.');
    assert.deepEqual(
      root.map(({ path, kind }) => [path, kind]),
      [
        ['repositories.yaml', 'file'],
        ['sacty.project.yaml', 'file'],
        ['skills', 'directory'],
      ],
    );
    const below = await source.list('./skills/', { recursive: true });
    const files = await source.read([...below.filter(({ kind }) => kind === 'file'), root[1]]);
    assert.deepEqual(
      files.map(({ path, data, executable }) => [path, Buffer.from(data), executable]),
      [
        ['skills/在庫/empty.txt', Buffer.from(''), false],
        ['skills/在庫/image.png', Buffer.from(image), false],
        ['skills/在庫/same.png', Buffer.from(image), false],
        ['skills/在庫/scripts/count.sh', Buffer.from('#!/bin/sh\n'), true],
        ['sacty.project.yaml', Buffer.from('version: 1\n'), false],
      ],
    );
    // The reference, the names and the content.
    assert.equal((await server.connections()).length, 3);
    await source.read(files.map(({ path }) => below.find((entry) => entry.path === path) ?? root[1]));
    assert.equal((await server.connections()).length, 3);

    const link = below.find(({ kind }) => kind === 'link') ?? assert.fail();
    await assert.rejects(source.read([link]), failsWith('link', 'skills/latest'));
    assert.equal((await source.locate('skills/latest/empty.txt'))?.path, 'skills/latest');
    assert.equal(await source.locate('skills/missing/x'), undefined);
    await assert.rejects(source.list('skills/latest'), failsWith('link'));
    await assert.rejects(source.list('missing'), failsWith('missing'));
    for (const path of ['../x', '/etc', 'skills/../../x']) {
      await assert.rejects(source.locate(path), failsWith('invalid'), path);
    }
  });
  assert.deepEqual(await server.leftovers(), []);
});

test('a server that cannot leave out content works too', async (t) => {
  const server = await serve(t);
  const dir = await server.create('app.git');
  git(dir, ['config', 'uploadpack.allowFilter', 'false']);
  commit(dir, [['100644', 'rules/a.md', 'text']]);
  await session(async (sources) => {
    const source = await sources.open({ repository: `${host}:app.git` });
    assert.deepEqual(await texts(source, 'rules'), { 'rules/a.md': 'text' });
  });
});

test('only the requested submodules are read, at their fixed commits', async (t) => {
  const server = await serve(t);
  const tools = await server.create('shared/tools.git');
  const nested = commit(tools, [['100755', 'run.sh', 'fixed']]);
  const rules = await server.create('team/rules.git');
  const modules = (text: string) => ['100644', '.gitmodules', text] as const;
  const fixed = commit(rules, [
    modules('[submodule "a.b"]\n\tpath = org/tools\n\turl = ../../shared/tools.git\n'),
    ['100644', 'org/rules.md', 'parent'],
    ['160000', 'org/tools', nested],
  ]);
  commit(tools, [['100755', 'run.sh', 'moved']]);
  commit(rules, [['100644', 'org/rules.md', 'moved']]);
  const app = await server.create('team/app.git');
  const urls = {
    'vendor/rules': '../rules.git',
    'vendor/other': `${host}:other.git`,
    'vendor/host': '/srv/git/x',
    'vendor/file': 'file:///srv/git/x',
    'vendor/outside': '../../../x.git',
    'vendor/helper': 'ext::tool',
  };
  const sections = Object.entries(urls).map(
    ([path, url]) => `[submodule "${path}"]\n\tpath = ${path}\n\turl = ${url}\n\tupdate = !false\n`,
  );
  commit(app, [
    modules(sections.join('')),
    ...[...Object.keys(urls), 'vendor/unknown'].map((path) => ['160000', path, fixed] as const),
  ]);

  const asked: string[] = [];
  const allows = ({ key }: { key: string }): boolean => {
    asked.push(key);
    return !key.endsWith('other');
  };
  await session(
    async (sources) => {
      const source = await sources.open({ repository: `${host}:team/app.git` });
      const entry = (await source.locate('vendor/rules/org')) ?? assert.fail();
      assert.deepEqual([entry.path, entry.kind, entry.oid], ['vendor/rules', 'submodule', fixed]);
      const parent = await source.submodule(entry);
      const [file, link] = await parent.list('org', { recursive: true });
      assert.equal(Buffer.from((await parent.read([file]))[0].data).toString(), 'parent');
      assert.deepEqual(await texts(await parent.submodule(link), '.'), { 'run.sh': 'fixed' });

      const open = async (path: string) => source.submodule((await source.locate(path)) ?? assert.fail());
      const before = (await server.connections()).length;
      await assert.rejects(open('vendor/other'), failsWith('denied', 'other.git'));
      for (const path of ['vendor/host', 'vendor/file', 'vendor/helper']) {
        await assert.rejects(open(path), failsWith('invalid', path), path);
      }
      for (const path of ['vendor/outside', 'vendor/unknown']) {
        await assert.rejects(open(path), failsWith('submodule', path), path);
      }
      assert.equal((await server.connections()).length, before);
      // What was fetched from Git never reaches this host, even if it is permitted.
      await assert.rejects(sources.open({ repository: '~/rules' }, source), failsWith('local'));
    },
    { allows, directories: ['~/'] },
  );
  assert.deepEqual(
    asked,
    ['team/app', 'team/rules', 'shared/tools', 'other'].map((path) => `${host}:${path}`),
  );
});

test('nothing connects without permission', async (t) => {
  const server = await serve(t);
  await session(
    async (sources) => {
      await assert.rejects(sources.open({ repository: `${host}:app.git` }), failsWith('denied', 'app.git'));
      for (const repository of ['app', './app', 'http://git.example.invalid/app', 'file:///srv/app']) {
        await assert.rejects(sources.open({ repository }), failsWith('invalid'), repository);
      }
      const secret = 'https://user:synthetic@git.example.invalid/app';
      await assert.rejects(
        sources.open({ repository: secret }),
        (error) => failsWith('invalid')(error) && !String(error).includes('synthetic'),
      );
    },
    { allows: () => false },
  );
  // The agent would identify the operator, so SSH cannot be anonymous.
  for (const permission of ['denied', 'anonymous'] as const) {
    await session(
      (sources) => assert.rejects(sources.open({ repository: `${host}:app.git` }), failsWith('denied')),
      { allows: () => permission },
    );
  }
  assert.deepEqual(await server.connections(), []);
});

test('the installed ssh accepts the options and reads the hosts of the operator', async (t) => {
  const home = await temporary(t);
  const env = remoteEnvironment(parseGitUrl(`${host}:app.git`), home);
  // It only prints the settings. Nothing connects and no key is read.
  const args = ['-c', `${env.GIT_SSH_COMMAND ?? ''} -G ${host}`];
  const { status, stdout, stderr } = spawnSync('sh', args, { cwd: home, env });
  assert.equal(status, 0, stderr.toString());
  const settings = stdout.toString().split('\n');
  for (const line of [
    'globalknownhostsfile /etc/ssh/ssh_known_hosts',
    'userknownhostsfile ../known_hosts',
    'identityfile none',
  ]) {
    assert.ok(settings.includes(line), line);
  }
});

test('SSH uses the agent, but no settings or keys of the user', async (t) => {
  const server = await serve(t);
  commit(await server.create('app.git'), [['100644', 'a.md', 'text']]);
  await session((sources) => sources.open({ repository: `${host}:app.git` }));
  const [connection] = await server.connections();
  for (const part of ['-F /dev/null', 'BatchMode=yes', 'IdentityFile=none', 'StrictHostKeyChecking=yes']) {
    assert.ok(connection.includes(part), part);
  }
  assert.match(connection, /AGENT=\S+/);
  assert.ok(!connection.includes(`HOME=${homedir()} `));
  await assert.rejects(
    session((sources) => sources.open({ repository: `${host}:app.git` }), {
      knownHosts: '/missing/known_hosts',
    }),
    failsWith('host_key'),
  );
});

test('a pointer of Git LFS never passes as content, and stops only those who need it', async (t) => {
  const server = await serve(t);
  commit(await server.create('app.git'), [
    ['100644', 'image.png', lfsPointer],
    ['100644', 'notes.md', `A pointer looks like this:\n${lfsPointer}`],
    ['100644', 'rules.md', 'text'],
  ]);
  await session(async (sources) => {
    const source = await sources.open({ repository: `${host}:app.git` });
    const [image, notes, rules] = await source.list('.');
    assert.equal((await source.read([notes, rules])).length, 2);
    await assert.rejects(source.read([rules, image]), failsWith('unreadable', 'image.png: Git LFS'));
    const marked = await source.read([image, notes, rules], { pointers: true });
    assert.deepEqual(
      marked.map(({ path, pointer }) => [path, pointer]),
      [
        ['image.png', true],
        ['notes.md', undefined],
        ['rules.md', undefined],
      ],
    );
  });
});

test('the limit covers all files and names the one that exceeds it', async (t) => {
  const server = await serve(t);
  commit(await server.create('app.git'), [
    ['100644', 'a.md', 'x'.repeat(60)],
    ['100644', 'b.md', 'y'.repeat(60)],
  ]);
  const read = (maxBytes: number) =>
    session(
      async (sources) => {
        const source = await sources.open({ repository: `${host}:app.git` });
        for (const entry of await source.list('.')) await source.read([entry]);
      },
      { maxBytes },
    );
  await read(120);
  await assert.rejects(read(119), failsWith('limit', 'b.md'));
  assert.deepEqual(await server.leftovers(), []);
});

test('a cancelled session ends and leaves nothing behind', async (t) => {
  const server = await serve(t);
  commit(await server.create('app.git'), [['100644', 'a.md', 'text']]);
  const signal = AbortSignal.abort();
  const opened = session((sources) => sources.open({ repository: `${host}:app.git` }), { signal });
  await assert.rejects(opened, failsWith('cancelled'));
  assert.deepEqual(await server.connections(), []);
  assert.deepEqual(await server.leftovers(), []);
});
