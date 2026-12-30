import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Delta } from '@sacty/contracts/worktree';
import { versionNotes } from '@sacty/domain/verification';

import { inspectProject, statedVersions } from '../../src/environment.js';
import { project, remoteFiles } from './support.js';

function changed(files: Record<string, string | null>): Delta {
  const delta: Delta = {};
  for (const [path, text] of Object.entries(files)) {
    delta[path] = text === null ? null : { data: Buffer.from(text).toString('base64') };
  }
  return delta;
}

test('a changed definition states its versions, but not those of its dependencies', () => {
  const manifest = { engines: { node: '>=22' }, devDependencies: { '@playwright/test': '1.61.0' } };
  const delta = changed({
    'apps/web/package.json': JSON.stringify(manifest),
    'apps/api/.python-version': '3.13\n',
    'apps/old/.nvmrc': null,
    'apps/next/.nvmrc': 'lts/*\n',
    'broken/package.json': '{',
    'src/version.ts': "export const node = '22';\n",
  });
  assert.deepEqual(statedVersions(delta), [
    { tool: 'node', version: '>=22', source: 'apps/web/package.json' },
    { tool: 'python', version: '3.13', source: 'apps/api/.python-version' },
  ]);
});

test('only a new version that does not fit is told after the survey of the base', async () => {
  const cases: [path: string, before: string, after: string, expected: RegExp | undefined][] = [
    ['.nvmrc', '20.18.1\n', '22\n', /合いません。node 22（\.nvmrc）に対して登録は 20\.18\.1/],
    ['.nvmrc', '20.18.1\n', '# LTS\n20.18.1\n', undefined],
    ['.nvmrc', '20.18.1\n', '20\n', undefined],
    [
      'package.json',
      '{"engines":{"node":"^20"},"dependencies":{"example":"1.0.0"}}',
      '{"engines":{"node":"^22"},"dependencies":{"example":"1.0.0"}}',
      /合いません。node \^22（package\.json）に対して登録は 20\.18\.1/,
    ],
    [
      'package.json',
      '{"engines":{"node":"^20"},"dependencies":{"example":"1.0.0"}}',
      '{"description":"在庫","engines":{"node":"^20"},"dependencies":{"example":"2.0.0"}}',
      undefined,
    ],
  ];
  const tools = { node: '20.18.1' };
  for (const [path, before, after, expected] of cases) {
    const { remote } = remoteFiles({ [path]: before, 'src/stock.mjs': 'export {};\n' });
    const target = project({ source: 'github', github: 'example/shop', checks: [['node', '--test']] });
    const { report: survey } = await inspectProject(target, 'a'.repeat(40), {}, remote);
    const environment = { name: 'web', image: 'web:1', reason: '', survey };
    const settings = { environment: { image: 'web:1', tools } };
    const notes = versionNotes({ environment }, settings, statedVersions(changed({ [path]: after })));
    if (expected === undefined) assert.deepEqual(notes, [], after);
    else assert.match(notes.join('\n'), expected);
  }
});
