import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ImageLabel } from '@sacty/contracts/task';

import { labelImage } from '../../src/project.js';

const digest = 'a'.repeat(64);

test('an image is told by its name, tag and digest, but never by its registry or path', () => {
  const cases: [image: string, expected: ImageLabel][] = [
    ['node', { name: 'node' }],
    ['node:22', { name: 'node', tag: '22' }],
    ['registry.internal:5000/team/node:22', { name: 'node', tag: '22' }],
    ['registry.internal:5000/node', { name: 'node' }],
    [`registry.internal/team/node@sha256:${digest}`, { name: 'node', digest }],
    [`registry.internal/team/node:22@sha256:${digest}`, { name: 'node', tag: '22', digest }],
    [`sha256:${digest}`, { digest }],
  ];
  for (const [image, expected] of cases) assert.deepEqual(labelImage(image), expected, image);
});

test('nothing is shown of a reference that could hold something else', () => {
  for (const image of ['user:password@registry.internal/node', 'node@latest', 'node@sha256:abc', '']) {
    assert.deepEqual(labelImage(image), {}, image);
  }
});
