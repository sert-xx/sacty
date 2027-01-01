import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Request } from '@sacty/contracts/job';
import type { File, Files } from '@sacty/contracts/worktree';
import { locate } from '@sacty/domain/job';
import { createFile } from '@sacty/system/worktree/files';

import { isLookup, serveSources, sourceIndex } from '../src/sources.js';

const text = (content: string): File => createFile(Buffer.from(content));

function request(stage: Request['stage'], files: Files): Request {
  return {
    version: 1,
    id: 'a'.repeat(32),
    stage,
    timeout_seconds: 60,
    files,
    context: {
      rules: [],
      skills: { knowledge: { source: 'skills/knowledge', text: '調べ方', locked: false } },
      knowledge: { SKILL: { source: 'decisions/SKILL.md', text: '決定の内容', locked: false } },
    },
    agent: { provider: 'claude' },
    input: { title: '小さな依頼', request: '', criteria: [] },
  };
}

async function temporary(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'sacty-sources-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

const call = (id: number, query: object): string =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'lookup', arguments: query } });

function serve(mode: string, index: string, input: string) {
  const fixture = join(import.meta.dirname, 'fixtures', 'lookup.ts');
  return spawnSync(process.execPath, ['--import', 'tsx', fixture, mode, index], {
    cwd: import.meta.dirname,
    input,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

test('sourceIndex freezes text files and gives a consultation its guides', async (t) => {
  // The computed name creates an ordinary field, as parsed JSON does.
  const files = {
    'a.txt': text('本文'),
    ['__proto__']: text('x'),
    'b.bin': createFile(Buffer.from([0, 0xff])),
  };
  const consultation = await sourceIndex(request('respond', files), await temporary(t));
  assert.deepEqual(JSON.parse(await readFile(consultation, 'utf8')), {
    'a.txt': '本文',
    ['__proto__']: 'x',
    // A skill named knowledge and a note named SKILL must not collide.
    '/guide/knowledge/SKILL.md': '決定の内容',
    '/guide/skills/knowledge/SKILL.md': '調べ方',
  });
  assert.equal((await stat(consultation)).mode & 0o777, 0o400);

  const plan = await sourceIndex(request('plan', files), await temporary(t));
  assert.deepEqual(JSON.parse(await readFile(plan, 'utf8')), { 'a.txt': '本文', ['__proto__']: 'x' });
});

test('a consultation finds the files of a packed skill under the name that a citation needs', async (t) => {
  const path = 'skills/stock/data/table.csv';
  const source = `@guide:${path}`;
  const pack = {
    'skills/stock/SKILL.md': text('在庫表を読む。\n'),
    [path]: text('品番,在庫\nR-356,25\n'),
    'skills/stock/photo.png': createFile(Buffer.from([0, 0xff])),
  };
  const base = request('respond', { [path]: text('プロジェクトの別の表\n') });
  const stock = { source: 'org/skills/stock', text: '', locked: false, packed: true as const };
  const consultation: Request = {
    ...base,
    context: { rules: [], skills: { stock } },
    input: { ...base.input, mode: 'ask' },
  };
  const index = await sourceIndex(consultation, await temporary(t), pack);

  const input = `${call(1, { operation: 'list' })}\n${call(2, { operation: 'search', pattern: 'R-356' })}\n`;
  const { status, stdout, stderr } = serve('sources', index, input);
  assert.equal(status, 0, stderr);
  const [list = '', found = ''] = stdout.split('\n');
  // The image cannot be shown, but it is not dropped without notice.
  const names = ['@guide:skills/stock/SKILL.md', source, '@guide:skills/stock/photo.png', path];
  assert.ok(list.includes(JSON.stringify(`${names.join('\n')}\n`)), list);
  assert.ok(found.includes(JSON.stringify(`${source}:2: R-356,25\n`)), found);

  const evidence = [{ source, quote: 'R-356,25', fact: '在庫数', line: 0 }];
  const answer = { reason: '表を読んだ', answer: '25個', evidence, assumptions: [], unknowns: [] };
  const located = locate(consultation.input, answer, consultation.files, undefined, undefined, true, pack);
  assert.equal(located.evidence[0].line, 2);
  const plan = await sourceIndex({ ...consultation, stage: 'plan' }, await temporary(t), pack);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(plan, 'utf8'))), [path]);
});

test('sourceIndex returns nothing without any text', async (t) => {
  const files = { 'b.bin': createFile(Buffer.from([0xff])) };
  assert.equal(await sourceIndex(request('implement', files), await temporary(t)), '');
});

test('sourceIndex never replaces an existing file', async (t) => {
  const home = await temporary(t);
  const path = join(home, 'sources.json');
  await writeFile(path, 'keep');
  await assert.rejects(sourceIndex(request('plan', { 'a.txt': text('a') }), home));
  assert.equal(await readFile(path, 'utf8'), 'keep');
});

test('only the lookup commands start a server', async () => {
  for (const mode of ['sources', 'discovery', 'candidates']) assert.equal(isLookup(mode), true, mode);
  for (const mode of ['', 'serve', 'related', 'toString']) assert.equal(isLookup(mode), false, mode);
  await assert.rejects(serveSources('serve', '/unused'), /検索方法が不正/);
});

test('a client can look up existing code over the standard streams of a process', async (t) => {
  const files = {
    'src/labels.ts': text('export function orderLabel() {\n  return "注文";\n}\n'),
    'src/unrelated.ts': text('export const size = 1;\n'),
  };
  const index = await sourceIndex(request('implement', files), await temporary(t));
  const input = [
    '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}',
    '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    call(2, { operation: 'related', pattern: '注文 orderLabel' }),
    call(3, { operation: 'read', path: 'src/labels.ts' }),
  ].join('\n');

  const { status, stdout, stderr } = serve('candidates', index, input);
  assert.equal(status, 0, stderr);
  const lines = stdout.trimEnd().split('\n');
  assert.equal(lines.length, 4, stdout);
  assert.match(lines[0] ?? '', /"protocolVersion"/);
  assert.match(lines[1] ?? '', /"enum":\["related"\]/);
  assert.deepEqual(JSON.parse(lines[2] ?? ''), {
    jsonrpc: '2.0',
    id: 2,
    result: {
      isError: false,
      content: [
        {
          type: 'text',
          text:
            '[Stage-start snapshot only. Check current files before acting.]\n' +
            'src/labels.ts:1: export function orderLabel() {\nsrc/labels.ts:2:   return "注文";\n',
        },
      ],
    },
  });
  assert.match(lines[3] ?? '', /"isError":true/);
});

test('the process fails without a readable index', async (t) => {
  const missing = join(await temporary(t), 'missing.json');
  const { status, stdout } = serve('sources', missing, '{"id":1,"method":"ping"}\n');
  assert.equal(status, 1);
  assert.equal(stdout, '');
});
