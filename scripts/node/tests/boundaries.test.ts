import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { findViolations } from '../boundaries.js';

function manifest(name: string, ...dependencies: string[]): string {
  return JSON.stringify({ name, dependencies: Object.fromEntries(dependencies.map((item) => [item, '*'])) });
}

async function violations(t: TestContext, files: Record<string, string>): Promise<string[]> {
  const root = await mkdtemp(path.join(tmpdir(), 'sacty-boundaries-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const all = { 'package.json': '{"name":"root","devDependencies":{"tool":"*"}}', ...files };
  for (const [name, content] of Object.entries(all)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  }
  return findViolations(root);
}

test('宣言した依存と領域内の参照を認める', async (t) => {
  const found = await violations(t, {
    'packages/contracts/package.json': manifest('@sacty/contracts'),
    'packages/contracts/src/job.ts': 'export type Job = string;',
    'packages/storage/package.json': manifest('@sacty/storage', '@sacty/contracts', 'driver'),
    'packages/storage/src/open.ts': [
      "import { readFile } from 'node:fs/promises';",
      "import type { Job } from '@sacty/contracts/job';",
      "import { rows } from './rows.js';",
      "const driver = await import('driver/promise');",
    ].join('\n'),
    'packages/storage/tests/open.test.ts': "import '../src/open.js'; import 'tool';",
  });

  assert.deepEqual(found, []);
});

test('ルートの版を読む CLI の入口に限り、製品のメタデータを参照できる', async (t) => {
  const version = "import release from '../../../package.json' with { type: 'json' };";
  const found = await violations(t, {
    'apps/cli/package.json': manifest('@sacty/cli'),
    'apps/cli/src/usage.ts': version + "import '../../../scripts/node/build.js';",
    'apps/cli/src/other.ts': version,
  });
  assert.deepEqual(found.sort(), [
    'apps/cli/src/other.ts: ../../../package.json は、ほかの領域を相対パスで参照しています',
    'apps/cli/src/usage.ts: ../../../scripts/node/build.js は、ほかの領域を相対パスで参照しています',
  ]);
});

test('ほかの領域への相対参照と、宣言のない依存を示す', async (t) => {
  const found = await violations(t, {
    'packages/contracts/package.json': manifest('@sacty/contracts'),
    'packages/system/package.json': manifest('@sacty/system'),
    'packages/system/src/run.ts': [
      "export { job } from '../../contracts/src/job.js';",
      "import type { Job } from '@sacty/contracts/job';",
      "import 'tool';",
    ].join('\n'),
  });

  assert.deepEqual(found, [
    'packages/system/src/run.ts: ../../contracts/src/job.js は、ほかの領域を相対パスで参照しています',
    'packages/system/src/run.ts: @sacty/contracts が packages/system/package.json の依存に宣言されていません',
    'packages/system/src/run.ts: tool が packages/system/package.json の依存に宣言されていません',
  ]);
});

test('使われていない依存を示し、枠組みが読み込む web の依存は除く', async (t) => {
  const found = await violations(t, {
    'apps/cli/package.json': manifest('@sacty/cli', 'yaml'),
    'apps/cli/tests/main.test.ts': "import 'yaml';",
    'apps/web/package.json': manifest('web', 'framework'),
    'apps/web/src/page.tsx': "import { api } from '@/lib/api';",
  });

  assert.deepEqual(found, ['apps/cli/package.json: yaml は src で使われていません']);
});

test('app への依存と、内側の層から外側への依存を示す', async (t) => {
  const found = await violations(t, {
    'apps/cli/package.json': manifest('@sacty/cli'),
    'packages/domain/package.json': manifest('@sacty/domain', '@sacty/storage'),
    'packages/domain/src/state.ts': "import '@sacty/storage/open';",
    'packages/storage/package.json': manifest('@sacty/storage', '@sacty/cli'),
    'packages/storage/src/open.ts': "import '@sacty/cli/main';",
  });

  assert.deepEqual(found, [
    'packages/domain/package.json: 内側の層から @sacty/storage には依存できません',
    'packages/storage/package.json: app の @sacty/cli には依存できません',
  ]);
});

test('試験だけが使う依存にも、同じ向きを求める', async (t) => {
  const found = await violations(t, {
    'apps/cli/package.json': manifest('@sacty/cli'),
    'packages/domain/package.json':
      '{"name":"@sacty/domain","devDependencies":{"@sacty/cli":"*","@sacty/storage":"*"}}',
    'packages/domain/tests/state.test.ts': "import '@sacty/cli/main'; import '@sacty/storage/open';",
    'packages/storage/package.json': manifest('@sacty/storage', '@sacty/domain'),
    'packages/storage/src/open.ts': "import '@sacty/domain/state';",
  });

  assert.deepEqual(found, [
    'packages/domain/package.json: app の @sacty/cli には依存できません',
    'packages/domain/package.json: 内側の層から @sacty/storage には依存できません',
    '依存が循環しています: @sacty/domain → @sacty/storage → @sacty/domain',
  ]);
});

test('領域の循環を示す', async (t) => {
  const found = await violations(t, {
    'packages/config/package.json': manifest('@sacty/config', '@sacty/system'),
    'packages/config/src/load.ts': "import '@sacty/system/process';",
    'packages/system/package.json': manifest('@sacty/system', '@sacty/config'),
    'packages/system/src/process.ts': "import '@sacty/config/load';",
  });

  assert.deepEqual(found, ['依存が循環しています: @sacty/config → @sacty/system → @sacty/config']);
});
