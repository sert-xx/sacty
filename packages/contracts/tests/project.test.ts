import assert from 'node:assert/strict';
import { test } from 'node:test';

import { namePattern } from '../src/config.js';
import { ContextFormat, defaultBaseEnvironment, definitionFiles, ProjectFaultCode } from '../src/project.js';

// Repositories, clients and stored records use these values. They are spelled
// out so that a renamed value fails here instead of in a registered project.
test('the names in a project definition keep their values', () => {
  assert.deepEqual(definitionFiles, { project: 'sacty.project.yaml', repositories: 'repositories.yaml' });
  assert.deepEqual(Object.values(ContextFormat), ['sacty-v1', 'kouba']);
  assert.deepEqual(Object.values(ProjectFaultCode), [
    'unregistered',
    'moved',
    'ambiguous',
    'unreachable',
    'invalid',
    'forbidden',
  ]);
});

test('an environment can be registered under the name of the default base', () => {
  assert.equal(defaultBaseEnvironment, 'sacty-base');
  assert.match(defaultBaseEnvironment, namePattern);
});

// A fault can become the problem of a task, whose code has this format.
test('every fault code is a valid name', () => {
  for (const code of Object.values(ProjectFaultCode)) assert.match(code, namePattern);
});
