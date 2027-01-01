import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { markers } from './container-support.js';

// A leak is only noticed if both sides use the same text. With a difference, the
// tests of the CLIs would still pass, so compare the copies without a container.
test('the provider looks for exactly the markers that the tests send', async () => {
  const provider = await readFile(new URL('../../../docker/test-provider.mjs', import.meta.url), 'utf8');
  const known = new Set(provider.match(/\bSACTY_[A-Z_]+\b/g));
  assert.deepEqual([...known].sort(), Object.values(markers).sort());
  assert.ok(provider.includes(`if (data.includes('${markers.hidden}')) diagnostic = `));
});

test('the file that no tool may show still has the text that would reveal it', async () => {
  const read = (name: string) => readFile(new URL(`../../../docker/${name}`, import.meta.url), 'utf8');
  const constants = /^const outside = '\/usr\/local\/bin\/([\w-]+)';\nconst hidden = '(.+)';$/m;
  const [, name, hidden] = constants.exec(await read('test-skill.mjs')) ?? [];
  assert.ok(name && hidden);
  assert.ok((await read(name)).includes(hidden));
});
