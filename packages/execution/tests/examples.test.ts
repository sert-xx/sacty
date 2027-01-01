import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  managedBy,
  managerLabel,
  podManifest,
  publisherStage,
  publisherTarget,
  stageLabel,
  taskTarget,
} from '../src/pod.js';
import type { Target } from '../src/pod.js';
import { attempt, image, runtimeId, workspace } from './support.js';

const read = (name: string): Promise<string> => readFile(new URL(`../../../${name}`, import.meta.url), 'utf8');

function labels(target: Target): Record<string, string> {
  const pod = podManifest(target, 'demo', 2048) as { metadata: { labels: Record<string, string> } };
  return pod.metadata.labels;
}

// A policy that selects nothing is valid for the cluster and blocks nothing.
test('the example policy selects the Pods of separate checks and no others', async () => {
  const policy = await read('examples/kubernetes/verify-isolation.yaml');
  const [, block = ''] = /^ {4}matchLabels:\n((?: {6}\S.*\n)+)/m.exec(policy) ?? [];
  assert.notEqual(block, '');
  const selector = block
    .trimEnd()
    .split('\n')
    .map((line) => line.trim().split(': '));
  const selects = (target: Target): boolean => {
    const own = labels(target);
    return selector.every(([key = '', value]) => own[key] === value);
  };
  assert.equal(selects(taskTarget(attempt)), true);
  assert.equal(selects(taskTarget({ ...attempt, stage: 'implement' })), false);
  assert.equal(selects(taskTarget(workspace)), false);
  assert.equal(selects(publisherTarget(image, runtimeId)), false);
});

test('the guide names the labels of the Pods', async () => {
  const guide = await read('docs/runtime.md');
  for (const text of [
    `\`${managerLabel}: ${managedBy}\``,
    `'${managerLabel}=${managedBy},${stageLabel}=${attempt.stage}'`,
    `| \`${stageLabel}\` |`,
    `| \`${taskTarget(workspace).stage}\` |`,
    `| \`${publisherStage}\` |`,
  ]) {
    assert.ok(guide.includes(text), text);
  }
});
