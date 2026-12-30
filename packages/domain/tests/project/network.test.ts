import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Backend } from '@sacty/contracts/config';

import { networkNote } from '../../src/project.js';

test('only a container that starts without a network counts as offline', () => {
  const cases: [Pick<Backend, 'kind' | 'network' | 'workspace'>, RegExp][] = [
    [{ kind: 'docker' }, /ネットワークなし/],
    [{ kind: 'docker', network: '' }, /ネットワークなし/],
    [{ kind: 'docker', network: 'none' }, /ネットワークなし/],
    [{ kind: 'docker', network: 'none', workspace: 'task' }, /ネットワークなし/],
    // The agents need the network, and the checks share their container.
    [{ kind: 'docker', workspace: 'task' }, /止めていません/],
    [{ kind: 'docker', network: '', workspace: 'task' }, /止めていません/],
    // A name does not tell whether that network leads anywhere.
    [{ kind: 'docker', network: 'workers' }, /不明/],
    [{ kind: 'docker', network: 'workers', workspace: 'task' }, /不明/],
    [{ kind: 'kubernetes' }, /不明/],
    [{ kind: 'kubernetes', workspace: 'task' }, /不明/],
    [{ kind: 'manager', workspace: 'task' }, /不明/],
    [{ kind: 'http' }, /不明/],
  ];
  for (const [backend, expected] of cases) {
    assert.match(networkNote(backend), expected, JSON.stringify(backend));
  }
});
