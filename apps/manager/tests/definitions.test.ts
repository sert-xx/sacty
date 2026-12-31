import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Config } from '@sacty/contracts/config';

import { openDefinitions } from '../src/definitions.js';
import { config, directory, project } from './support.js';

const registered = 'https://github.com/example/stock.git';

async function open(
  env: NodeJS.ProcessEnv,
  projects: Config['projects'] = {},
): Promise<{ opened: boolean; warnings: string[] }> {
  const warnings: string[] = [];
  const defines = await openDefinitions(config({ projects }), env, (line) => warnings.push(line));
  return { opened: defines !== undefined, warnings };
}

test('only registrations that were given to this process are read', async (t) => {
  const home = await directory(t);
  await mkdir(join(home, '.sacty'));
  // Reading it would be reported.
  await writeFile(join(home, '.sacty', 'config.yaml'), 'unknown: true\n');
  for (const env of [{}, { HOME: home }, { HOME: home, SACTY_CONFIG: '', SACTY_PROJECTS_JSON: '' }]) {
    assert.deepEqual(await open(env), { opened: false, warnings: [] });
  }

  const file = join(home, 'projects.yaml');
  await writeFile(file, `projects:\n  stock: ${registered}\n`);
  for (const env of [
    { HOME: home, SACTY_CONFIG: file },
    { HOME: home, SACTY_PROJECTS_JSON: JSON.stringify({ stock: registered }) },
  ]) {
    assert.deepEqual(await open(env), { opened: true, warnings: [] });
  }
});

test('registrations that cannot be read are reported and leave the settings in use', async (t) => {
  const missing = join(await directory(t), 'missing.yaml');
  for (const env of [
    { SACTY_CONFIG: missing },
    { SACTY_PROJECTS_JSON: '[' },
    { SACTY_CONFIG: missing, SACTY_PROJECTS_JSON: '{}' },
  ]) {
    const { opened, warnings } = await open(env);
    assert.deepEqual([opened, warnings.length], [false, 1], JSON.stringify(env));
    assert.match(warnings[0], /作業対象には公開しません/);
  }

  const json = JSON.stringify({ stock: registered, shop: registered, broken: 'http://example.org/a' });
  const { opened, warnings } = await open({ SACTY_PROJECTS_JSON: json }, { shop: project });
  assert.equal(opened, true);
  assert.deepEqual(warnings.map((line) => line.split(':')[0]).sort(), ['broken', 'shop']);
});
