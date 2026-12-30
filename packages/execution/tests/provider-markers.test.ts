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
