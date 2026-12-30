import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { KnowledgeProposal } from '@sacty/application/ports';
import type { GitLayer } from '@sacty/contracts/config';
import { parseJson } from '@sacty/contracts/json';
import type { ContextEdit } from '@sacty/contracts/task';

import { createContexts } from '../../src/contextgit.js';
import { fields } from '../../src/contextgit/api.js';
import type { Fields } from '../../src/contextgit/api.js';
import { callApi, systemGh } from '../../src/github/gh.js';
import { failsWith } from '../github/support.js';
import { settings } from './support.js';

// The browser test of the console puts this script in the place of gh. Here it
// answers the real calls, so that it cannot fall behind them unnoticed.
const script = join(import.meta.dirname, '../../../../.tools/web/smoke/gh.sh');

test('the synthetic GitHub of the browser test finds only the draft that was sent', async (t) => {
  const bin = await mkdtemp(join(tmpdir(), 'sacty-smoke-gh-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(join(bin, 'gh'), await readFile(script), { mode: 0o700 });
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  const sent = async (name: string): Promise<Fields> =>
    fields(parseJson(await readFile(join(bin, name), 'utf8')));

  const layer: GitLayer = {
    name: 'team',
    github: 'example/study',
    ref: 'refs/heads/main',
    write: 'pull_request',
    decisions: true,
  };
  const current = settings({ study: { git: [layer] } });
  const contexts = createContexts();
  const { study } = await contexts.load(current.config, ['study'], { project: 'sample' });
  const versions = study.versions ?? [];
  const edit: ContextEdit = {
    profile: 'study',
    layer: 'team',
    commit: versions[0].commit,
    file: 'knowledge/stock.md',
    text: '# 在庫の境界\n\n残数は 0 を下限にする。\n',
  };
  const proposal: KnowledgeProposal = {
    project: 'sample',
    decision: false,
    evidence: 'study',
    versions,
    permit: () => Promise.resolve(),
  };
  const { preview } = await contexts.propose(current, edit, proposal);
  const saved = await contexts.propose(current, { ...edit, preview }, proposal);
  assert.equal(saved.url, 'https://github.com/example/study/pull/7');

  const branch = `sacty-v2/context-${preview.slice(0, 24)}`;
  assert.deepEqual(await sent('refs'), { ref: `refs/heads/${branch}`, sha: saved.commit });
  const { head, base, draft } = await sent('pr');
  assert.deepEqual({ head, base, draft }, { head: branch, base: 'main', draft: true });

  const other = `sacty-v2/context-${'0'.repeat(24)}`;
  const query = `state=open&head=${encodeURIComponent(`example:${other}`)}`;
  for (const path of [`git/ref/heads/${other}`, `pulls?${query}`]) {
    const lookup = callApi(systemGh, `repos/example/study/${path}`, undefined);
    await assert.rejects(lookup, failsWith('unavailable'), path);
  }
});
