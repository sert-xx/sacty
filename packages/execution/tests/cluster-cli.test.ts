import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';
import type { Request, Spec } from '@sacty/contracts/job';

import { lab, openCluster } from './cluster-support.js';
import { markers, text, verification } from './container-support.js';

// The real CLIs run against docker/test-provider.mjs on the loopback of a Pod.
// Their own sandbox and the lookup have to work under the limits of the Pod. The
// provider checks what reaches the model and puts a deviation into its answer.
const image = 'sacty-v2-contract:dev';
const context = process.env.SACTY_TEST_KUBE_CONTEXT;
const cli = {
  skip:
    context && process.env.SACTY_TEST_CLI === '1'
      ? false
      : `set SACTY_TEST_CLI=1, SACTY_TEST_KUBE_CONTEXT and KUBECONFIG for a kind-sacty-* cluster that has ${image}`,
  timeout: 600_000,
};

/** An implementation that has nothing to change. The provider only confirms its input. */
function implementation(spec: Spec, provider: ProviderName, offline: boolean): Request {
  const hidden = text(markers.hidden);
  return {
    ...verification(spec, []),
    stage: 'implement',
    timeout_seconds: 60,
    files: {
      'sample.txt': text('fixture'),
      'AGENTS.md': hidden,
      'CLAUDE.md': hidden,
      'lookup.ts': text(`function lookupTarget() { return '${markers.proof}' }`),
      // The optional lookup cannot start. The stage has to succeed without it.
      ...(offline && { 'missing-lookup.txt': text('fixture') }),
    },
    context: {
      rules: [{ source: 'selected/rules.md', text: markers.rule }],
      skills: { selected: { source: 'selected/SKILL.md', text: markers.skill, locked: false } },
    },
    discovery: true,
    agent: { provider, model: provider === 'claude' ? 'haiku' : 'test-model' },
    credential: { mode: 'api-key', value: 'synthetic-api-key-not-valid' },
    input: { title: '合成の依頼', request: '', criteria: ['応答を確認できる'] },
  };
}

test('the CLIs return a structured answer from a Pod', cli, async (t) => {
  const target = await openCluster(t, context ?? '');
  for (const provider of ['claude', 'codex'] as const) {
    for (const offline of [false, true]) {
      const title = `${provider} ${offline ? 'without' : 'with'} the lookup`;
      await t.test(title, { timeout: 120_000 }, async (t) => {
        const { backend, spec, until, finished } = lab(t, target, { image }, { stage: 'implement' });
        await backend.ensure(spec);
        await until(spec, 'ready');
        await backend.submit(spec, implementation(spec, provider, offline));
        const { problem, summary, changes, usage } = await finished(spec);
        assert.equal(problem, undefined);
        assert.deepEqual({ summary, changes }, { summary: 'ローカルの応答を確認しました。', changes: {} });
        assert.ok(usage.output_tokens > 0);
      });
    }
  }
});
