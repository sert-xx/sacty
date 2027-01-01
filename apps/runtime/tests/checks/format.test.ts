import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Request, Result } from '@sacty/contracts/job';
import { validateResult } from '@sacty/domain/job';

import { checkFormatter, formatChanges } from '../../src/checks/format.js';
import { biomeBinary } from '../../src/prompt.js';
import { type Area, markEnvironment, prepareArea, textFile, verification } from './support.js';

const usage = { input_tokens: 3, output_tokens: 1 };

function implementation(extra: Partial<Request> = {}): Request {
  const files = { 'biome.json': textFile('{}'), 'src/current.ts': textFile('const b=2') };
  const base = verification([], { stage: 'implement', format: 'biome', files, ...extra });
  return { ...base, input: { ...base.input, allowed_paths: ['src'] } };
}

function changed(): Result {
  return {
    summary: '差分',
    changes: {
      'src/changed.ts': textFile('const a=1\n', true),
      'src/invalid.ts': textFile('broken'),
      'src/deleted.ts': null,
      'src/skip.md': textFile('doc'),
      'outside.js': textFile('unauthorized'),
    },
    usage,
  };
}

async function formatter(t: TestContext, script: string): Promise<Area & { binary: string }> {
  const area = await prepareArea(t, implementation().files);
  const binary = join(area.root, 'formatter');
  await writeFile(binary, `#!/bin/sh\n${script}`, { mode: 0o700 });
  return { ...area, binary };
}

test('the formatter is expected where the image installs the dependencies', async () => {
  const recipe = await readFile(join(import.meta.dirname, '../../../../docker/Dockerfile.npm'), 'utf8');
  const directory = /^WORKDIR (\S+)\nCOPY --from=inputs /m.exec(recipe)?.[1];
  assert.equal(biomeBinary, `${directory}/node_modules/.bin/biome`);
});

test('a formatter that starts lets the work begin', async (t) => {
  markEnvironment(t);
  const { root, binary } = await formatter(
    t,
    'test "$*" = --version && test -z "$SACTY_TEST_MARKER" && test -d source && touch started',
  );
  assert.equal(await checkFormatter(implementation(), root, undefined, binary), undefined);
  assert.ok(existsSync(join(root, 'started')));
});

test('a formatter that cannot start is a problem of the image, without any usage', async (t) => {
  // The launcher ends like this without the program for its platform.
  const { root, binary } = await formatter(t, 'exit 1');
  for (const tool of [binary, `${binary}.missing`]) {
    const result = await checkFormatter(implementation(), root, undefined, tool);
    validateResult(result, 'implement');
    assert.ok(result.problem);
    assert.equal(result.problem.code, 'environment');
    assert.match(result.problem.message, /AI を起動する前.*新しく依頼.*再試行/);
    assert.deepEqual(result.usage, { input_tokens: 0, output_tokens: 0 });
  }
  assert.equal(await checkFormatter(implementation(), root, AbortSignal.abort(), binary), undefined);
});

test('the formatter is only needed if a permitted edit could be formatted', async (t) => {
  const { root, binary } = await formatter(t, 'touch started; exit 127');
  const files = { 'biome.json': textFile('{}'), 'README.md': textFile('doc'), 'src/a.ts': textFile('') };
  const base = implementation({ files });
  const limited = (...paths: string[]): Request => ({
    ...base,
    input: { ...base.input, allowed_paths: paths },
  });
  const plain = implementation({ files: { 'src/a.ts': textFile('') } });
  for (const request of [implementation({ format: undefined }), plain, limited('README.md')]) {
    assert.equal(await checkFormatter(request, root, undefined, binary), undefined);
  }
  assert.equal(existsSync(join(root, 'started')), false);
  // A new path can still become a directory with code in it.
  for (const request of [limited(), limited('README.md', 'docs'), limited('README.md', 'src/a.ts')]) {
    const result = await checkFormatter(request, root, undefined, binary);
    assert.equal(result?.problem?.code, 'environment');
  }
});

test('formats only permitted changes, without the workspace', async (t) => {
  markEnvironment(t);
  const { root, dir, home, binary } = await formatter(
    t,
    `test -z "$SACTY_TEST_MARKER" && test "$1" = format || exit 127
    test -f biome.json && test ! -e src/current.ts || exit 127
    case "$2" in
      --stdin-file-path=src/changed.ts) sed 's/const a=1/const a = 1;/' ;;
      --stdin-file-path=src/invalid.ts) exit 1 ;;
      *) exit 127 ;;
    esac`,
  );
  const before = changed();
  const result = await formatChanges(implementation(), before, dir, home, undefined, binary);
  assert.equal(result.problem, undefined);
  assert.deepEqual(before, changed());
  const changes = { ...before.changes, 'src/changed.ts': textFile('const a = 1;\n', true) };
  assert.deepEqual(result, {
    ...before,
    changes,
    formatting: { before: digest(before.changes), after: digest(changes), count: 1 },
  });
  validateResult(result, 'implement');
  assert.deepEqual((await readdir(root)).sort(), ['formatter', 'source']);
});

test('reports a formatter that cannot be used and keeps the usage', async (t) => {
  const { dir, home, binary } = await formatter(t, 'kill -KILL $$');
  for (const tool of [binary, `${binary}.missing`]) {
    const result = await formatChanges(implementation(), changed(), dir, home, undefined, tool);
    assert.equal(result.problem?.code, 'environment');
    assert.equal(result.changes, undefined);
    assert.deepEqual(result.usage, usage);
  }
  const aborted = await formatChanges(implementation(), changed(), dir, home, AbortSignal.abort(), binary);
  assert.equal(aborted.problem?.code, 'environment');
});

test('leaves the result alone without a request or with new settings', async (t) => {
  const { dir, home, binary } = await formatter(t, 'exit 127');
  const result = changed();
  assert.equal(
    await formatChanges(implementation({ format: undefined }), result, dir, home, undefined, binary),
    result,
  );
  for (const name of ['biome.json', 'apps/ui/biome.jsonc', '.editorconfig']) {
    const redefined = { ...result, changes: { ...result.changes, [name]: null } };
    assert.equal(await formatChanges(implementation(), redefined, dir, home, undefined, binary), redefined);
  }
  assert.ok(existsSync(home));
  const plain = implementation({ files: { 'src/current.ts': textFile('const b=2') } });
  assert.equal(await formatChanges(plain, result, dir, home, undefined, binary), result);
});
