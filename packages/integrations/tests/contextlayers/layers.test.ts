import assert from 'node:assert/strict';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { composeSactyV1, LayerError } from '@sacty/config/sacty-v1';
import { digest } from '@sacty/contracts/digest';
import { createFile } from '@sacty/system/worktree/files';

import { readLayers } from '../../src/contextlayers.js';
import type { ContextLayers } from '../../src/contextlayers.js';
import type { GitSourceOptions } from '../../src/gitsource.js';
import { commit, failsWith, git, lfsPointer, serve, session, temporary } from '../gitsource/support.js';
import type { Row } from '../gitsource/support.js';

const host = 'git@git.example.invalid';

/** Reads from the default branch or, for a directory of this host, its current content. */
function read(
  repository: string,
  path: string,
  options: Partial<GitSourceOptions> = {},
  ref?: string,
): Promise<ContextLayers> {
  return session(
    async (sources) => readLayers(sources, await sources.open({ repository, ref }), path),
    options,
  );
}

function modules(urls: Readonly<Record<string, string>>): Row {
  const sections = Object.entries(urls).map(
    ([path, url]) => `[submodule "${path}"]\n\tpath = ${path}\n\turl = ${url}\n`,
  );
  return ['100644', '.gitmodules', sections.join('')];
}

async function write(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

function stopsAt(place: string, text: string): (error: unknown) => boolean {
  return (error) =>
    error instanceof LayerError && error.message.startsWith(`${place}: `) && error.message.includes(text);
}

test('layers from several repositories arrive with their helpers at fixed versions', async (t) => {
  const server = await serve(t);
  const script = '#!/bin/sh\necho 3\n';
  const guide = '---\ndescription: 在庫を数える\n---\nscripts/count.sh を使う\n';
  const tools = commit(await server.create('shared/tools.git'), [
    ['100644', 'count/SKILL.md', guide],
    ['100755', 'count/scripts/count.sh', script],
    ['100644', 'count/.env', 'synthetic'],
  ]);
  const skills = commit(await server.create('shared/skills.git'), [
    modules({ more: '../tools.git' }),
    ['100644', 'review/SKILL.md', '確認する'],
    ['160000', 'more', tools],
  ]);
  const companyDir = await server.create('company/rules.git', 'trunk');
  const company = commit(companyDir, [['100644', 'org/rules.md', '会社の規約']], 'trunk');
  git(companyDir, ['tag', 'v1']);
  commit(companyDir, [['100644', 'org/rules.md', '次の規約']], 'trunk');
  const manifest = 'extends: ../base\n';
  const parent = `extends:\n  repo: ${host}:company/rules.git\n  ref: v1\n  path: org\n`;
  const team = commit(await server.create('team/rules.git'), [
    modules({ 'teams/a/skills/org': '../../shared/skills.git', 'app/vendor': '../missing.git' }),
    ['100644', 'teams/a/README.md', '説明'],
    ['100644', 'teams/a/sacty-context.yaml', manifest],
    ['160000', 'teams/a/skills/org', skills],
    ['160000', 'app/vendor', skills],
    ['100644', 'teams/base/rules/b.md', '共通の規約'],
    ['100644', 'teams/base/sacty-context.yaml', parent],
  ]);

  const { layers, versions, origins } = await read(`${host}:team/rules.git`, 'teams/a');
  const url = (name: string): string => `${host}:${name}.git`;
  const names = [
    `${url('company/rules')}//org`,
    `${url('team/rules')}//teams/base`,
    `${url('team/rules')}//teams/a`,
  ];
  const file = (text: string, executable = false) => createFile(Buffer.from(text), executable);
  assert.deepEqual(
    layers.map(({ source }) => source),
    names,
  );
  assert.deepEqual(layers[0].entries, { 'rules.md': file('会社の規約') });
  assert.deepEqual(layers[2].entries, {
    'sacty-context.yaml': file(manifest),
    'skills/org/.gitmodules': 'unread',
    'skills/org/more/count/.env': 'unread',
    'skills/org/more/count/SKILL.md': file(guide),
    'skills/org/more/count/scripts/count.sh': file(script, true),
    'skills/org/review/SKILL.md': file('確認する'),
  });

  const common = { origin: 'git', url: url('team/rules'), ref: 'refs/heads/main', commit: team } as const;
  const digests = layers.map(({ entries }) => digest(entries));
  assert.deepEqual(versions, [
    {
      name: names[0],
      origin: 'git',
      url: url('company/rules'),
      ref: 'refs/tags/v1',
      commit: company,
      directory: 'org',
      digest: digests[0],
    },
    { ...common, name: names[1], directory: 'teams/base', digest: digests[1] },
    {
      ...common,
      name: names[2],
      directory: 'teams/a',
      digest: digests[2],
      submodules: [
        { path: 'teams/a/skills/org', url: url('shared/skills'), commit: skills },
        { path: 'teams/a/skills/org/more', url: url('shared/tools'), commit: tools },
      ],
    },
  ]);
  assert.deepEqual(origins, ['team/rules', 'shared/skills', 'shared/tools', 'company/rules'].map(url));
  const connections = await server.connections();
  assert.ok(!connections.some((line) => line.includes('missing.git')));

  // The composition accepts the layers as they are.
  const { pack = {}, record, stages } = composeSactyV1(layers);
  assert.deepEqual(record.scripts, ['skills/count/scripts/count.sh']);
  assert.deepEqual(pack['skills/count/scripts/count.sh'], file(script, true));
  assert.equal(pack['skills/count/.env'], undefined);
  const rules = stages.plan?.rules.map(({ text }) => text) ?? [];
  assert.deepEqual(rules.slice(-2), ['会社の規約', '共通の規約']);
});

test('a layer can be inside of a submodule', async (t) => {
  const server = await serve(t);
  const rules = commit(await server.create('rules.git'), [
    modules({ 'app/vendor': '../missing.git' }),
    ['160000', 'app/vendor', '1'.repeat(40)],
    ['100644', 'base/rules.md', '共通'],
    ['100644', 'org/sacty-context.yaml', 'extends: ../base\n'],
    ['100644', 'rules.md', '根'],
  ]);
  commit(await server.create('app.git'), [modules({ vendor: '../rules.git' }), ['160000', 'vendor', rules]]);

  const { layers, versions } = await read(`${host}:app.git`, 'vendor/org');
  assert.deepEqual(
    versions.map(({ directory }) => directory),
    ['vendor/base', 'vendor/org'],
  );
  assert.deepEqual(Object.keys(layers[0].entries), ['rules.md']);
  const submodules = [{ path: 'vendor', url: `${host}:rules.git`, commit: rules }];
  assert.deepEqual(
    versions.map((version) => version.submodules),
    [submodules, submodules],
  );
  const { layers: whole } = await read(`${host}:app.git`, 'vendor');
  assert.deepEqual(Object.keys(whole[0].entries), ['rules.md']);
  await assert.rejects(read(`${host}:app.git`, 'vendor/missing'), failsWith('invalid', 'vendor/missing'));
});

test('a cycle and too many layers stop', async (t) => {
  const server = await serve(t);
  const repository = `${host}:loop.git`;
  commit(await server.create('loop.git'), [
    ['100644', 'a/sacty-context.yaml', 'extends: ../b\n'],
    ['100644', 'b/sacty-context.yaml', 'extends: ../a\n'],
    ['100644', 'self/sacty-context.yaml', 'extends: ./\n'],
    // The same version under another name.
    ['100644', 'sacty-context.yaml', `extends: ${repository}#main\n`],
  ]);
  for (const [path, last] of Object.entries({ a: '//b', self: '//self', '.': '' })) {
    const place = `${repository}${last}/sacty-context.yaml`;
    await assert.rejects(read(repository, path), stopsAt(place, '循環'), path);
  }

  const root = await temporary(t);
  await write(root, { '1/rules.md': '1' });
  for (let layer = 2; layer <= 11; layer++) {
    await write(root, { [`${layer}/sacty-context.yaml`]: `extends: ../${layer - 1}\n` });
  }
  const options = { directories: [root] };
  assert.equal((await read(root, '10', options)).layers.length, 10);
  await assert.rejects(read(root, '11', options), stopsAt('手元の規約//2/sacty-context.yaml', '10 層'));
});

test('current content of this host is identified without its place', async (t) => {
  const root = await temporary(t);
  const [child, parent] = ['child', 'parent'].map((name) => join(root, name));
  const manifest = `extends: ${parent}\n`;
  await write(child, { 'sacty-context.yaml': manifest, 'skills/a/SKILL.md': 'a', 'skills/a/run.sh': 'x' });
  await write(parent, { 'rules.md': '親' });
  const options = { directories: [root] };

  const { layers, versions, origins } = await read(child, '.', options);
  assert.deepEqual(origins, [child, parent]);
  assert.ok(!JSON.stringify([versions, layers.map(({ source }) => source)]).includes(root));
  assert.deepEqual(versions, [
    { name: '手元の規約 (2)', origin: 'local', ref: '', commit: '', digest: digest(layers[0].entries) },
    { name: '手元の規約', origin: 'local', ref: '', commit: '', digest: digest(layers[1].entries) },
  ]);
  // The digest is all that identifies this version, so it has to cover the mode as well.
  await chmod(join(child, 'skills/a/run.sh'), 0o755);
  const { versions: changed } = await read(child, '.', options);
  assert.equal(changed[0].digest, versions[0].digest);
  assert.notEqual(changed[1].digest, versions[1].digest);

  // Committed content comes from Git, so it cannot lead to another place on this host.
  git(child, ['init', '-q', '--template=', '--initial-branch=main']);
  commit(child, [['100644', 'sacty-context.yaml', manifest]]);
  await assert.rejects(read(child, '.', options, 'main'), failsWith('local', '手元の規約/sacty-context.yaml'));
});

test('a pointer of Git LFS stops only those who adopt its file', async (t) => {
  const server = await serve(t);
  const repository = `${host}:lfs.git`;
  commit(await server.create('lfs.git'), [
    ['100644', 'base/rules.md', '共通'],
    ['100644', 'base/skills/a/SKILL.md', '手順'],
    ['100644', 'base/skills/a/logo.png', lfsPointer],
    ['100644', 'team/sacty-context.yaml', 'extends: ../base\nremove:\n  skills: [a]\n'],
    ['100644', 'manifest/sacty-context.yaml', lfsPointer],
  ]);

  const image = 'skills/a/logo.png';
  const { layers } = await read(repository, 'team');
  assert.equal(layers[0].entries[image], 'pointer');
  const { stages } = composeSactyV1(layers);
  assert.deepEqual(Object.keys(stages.plan?.skills ?? {}), ['writing']);

  const base = await read(repository, 'base');
  assert.throws(() => composeSactyV1(base.layers), stopsAt(`${repository}//base/${image}`, 'Git LFS'));
  // Without this file, nobody knows whether there is a parent.
  await assert.rejects(
    read(repository, 'manifest'),
    stopsAt(`${repository}//manifest/sacty-context.yaml`, 'Git LFS'),
  );

  // Current content of this host can hold a pointer as well.
  const root = await temporary(t);
  await write(root, { 'rules.md': lfsPointer });
  const local = await read(root, '.', { directories: [root] });
  assert.throws(() => composeSactyV1(local.layers), stopsAt('手元の規約/rules.md', 'Git LFS'));
});

test('whatever is needed but cannot be read stops with its layer', async (t) => {
  const server = await serve(t);
  const base = `${host}:base.git`;
  const secret = 'https://user:synthetic@git.example.invalid/x.git';
  commit(await server.create('app.git'), [
    ['100644', 'parent/sacty-context.yaml', `extends: ${base}\n`],
    ['100644', 'secret/sacty-context.yaml', `extends: ${secret}#main\n`],
    ['100644', 'folder/sacty-context.yaml/x', 'x'],
    ['120000', 'link', 'parent'],
    modules({ 'needed/skills/org': '../base.git' }),
    ['160000', 'needed/skills/org', '1'.repeat(40)],
  ]);
  const app = `${host}:app.git`;
  const options = { allows: ({ url }: { url: string }) => url !== base };
  for (const [path, place] of Object.entries({ parent: 'parent/sacty-context.yaml', needed: 'needed' })) {
    await assert.rejects(read(app, path, options), failsWith('denied', `${app}//${place}: ${base}`), path);
  }
  await assert.rejects(
    read(app, 'secret', options),
    (error) => failsWith('invalid', 'secret/sacty-context.yaml')(error) && !String(error).includes('synthetic'),
  );
  await assert.rejects(read(app, 'folder'), stopsAt(`${app}//folder/sacty-context.yaml`, '通常のファイル'));
  await assert.rejects(read(app, 'link'), failsWith('link'));
  await assert.rejects(read(app, '../app'), failsWith('invalid'));
  const connections = await server.connections();
  assert.ok(!connections.some((line) => line.includes('base.git')));

  const root = await temporary(t);
  await write(root, { 'rules.md': '手元' });
  await mkdir(join(root, 'skills/org'), { recursive: true });
  await mkdir(join(root, 'vendor'));
  git(root, ['init', '-q', '--template=']);
  const rows = ['skills/org', 'vendor'].map((path) => `160000 ${'1'.repeat(40)}\t${path}\0`);
  git(root, ['update-index', '-z', '--index-info'], rows.join(''));
  const local = { directories: [root] };
  await assert.rejects(read(root, '.', local), failsWith('uninitialized', '手元の規約: skills/org'));
  await assert.rejects(read(root, 'vendor', local), failsWith('uninitialized', '手元の規約//vendor: vendor'));

  // A link is handed on, because it depends on its place whether it matters.
  const linked = await temporary(t);
  await write(linked, { 'rules.md': '手元' });
  await symlink('rules.md', join(linked, 'mcp.yaml'));
  const [layer] = (await read(linked, '.', { directories: [linked] })).layers;
  assert.equal(layer.entries['mcp.yaml'], 'link');
});
