import assert from 'node:assert/strict';
import { test } from 'node:test';

import { commandTools, toolName } from '../../src/project/tools.js';

const scripts: Record<string, string> = {
  '/test': 'vitest run',
  '/build': 'tsc -p . && node scripts/bundle.mjs',
  '/e2e': 'npm run build && "playwright" test',
  '/lint': 'eslint .',
  '/first': 'npm run second',
  '/second': 'npm run first; ./scripts/more.sh',
  'apps/shop/test': 'CI=1 npx playwright test',
};
const read = (name: string, directory: string): string | undefined => scripts[`${directory}/${name}`];

test('the tools of a check follow from its program and the scripts it names', () => {
  const cases: [command: string[], tools: string[]][] = [
    [['go', 'test', './...'], ['go']],
    [['/usr/local/bin/node', '--test'], ['node']],
    [['env', 'CI=1', 'python3', '-m', 'unittest'], ['python']],
    [['./gradlew', 'test'], ['java']],
    [
      ['mvn', '-q', 'verify'],
      ['java', 'maven'],
    ],
    [['npm', 'test'], ['node']],
    [
      ['npm', 'run', 'e2e', '--', '--prefix', 'other'],
      ['node', 'playwright'],
    ],
    [
      ['npm', '--prefix', './apps/shop/', 'test'],
      ['node', 'playwright'],
    ],
    [
      ['npm', 'test', '--workspace=apps/shop'],
      ['node', 'playwright'],
    ],
    [
      ['npm', 'exec', '--', 'playwright', 'test'],
      ['node', 'playwright'],
    ],
    [
      ['yarn', 'lint'],
      ['node', 'yarn'],
    ],
    [
      ['sacty-npm', 'tsc', '--noEmit', '--then', 'npm', 'run', 'e2e'],
      ['node', 'playwright', 'sacty-npm'],
    ],
    [
      ['sacty-playwright', 'sacty-npm', 'playwright', 'test'],
      ['node', 'playwright', 'sacty-npm'],
    ],
    // It has to be in the image, because no package manager starts it.
    [['pytest', '-q'], ['pytest']],
    [['git', 'diff', '--check'], []],
  ];
  for (const [command, tools] of cases) {
    const found = commandTools(command, read);
    assert.deepEqual([found.tools, found.opaque], [tools, false], command.join(' '));
  }
});

test('only a command without any unknown step shows that it does without a tool', () => {
  const cases: [command: string[], script: string, traced: boolean][] = [
    [['node', '--test', 'test/unit'], '', true],
    [['npm', 'test'], 'tsc --noEmit && vitest run', true],
    [['npm', 'test'], 'CI=1 npx jest', true],
    [['sacty-npm', 'biome', 'check'], '', true],
    // Any file or list of tasks can start a browser.
    [['node', 'scripts/check.mjs'], '', false],
    [['npm', 'test'], 'node scripts/check.mjs', false],
    [['npm', 'test'], 'turbo run test', false],
    [['npm', 'test'], 'cd e2e && npm test', false],
    [['npm', 'test'], 'make test', false],
    [['npm', 'test', '--workspaces'], 'vitest run', false],
    [['pnpm', '-r', 'test'], 'vitest run', false],
    [['npm', 'test', '-w', 'a', '-w', 'b'], 'vitest run', false],
    [['./gradlew', 'test'], '', false],
  ];
  for (const [command, script, traced] of cases) {
    const found = commandTools(command, (name) => (name === 'test' ? script : undefined));
    assert.equal(found.traced, traced, `${command.join(' ')}: ${script}`);
  }
});

test('the scripts that npm runs around another one count as well', () => {
  const around: Record<string, string> = { test: 'node --test', posttest: 'playwright test' };
  const found = commandTools(['npm', 'test'], (name) => around[name]);
  assert.deepEqual(found, { tools: ['node', 'playwright'], opaque: false, traced: true });
});

test('a check that hides its work is marked as such', () => {
  const cases: [command: string[], tools: string[]][] = [
    [['./scripts/check.sh'], []],
    [['sh', '-c', 'cd api && go vet ./...'], ['go']],
    [['make', 'test'], ['make']],
    [['npm', 'run', 'absent'], ['node']],
    [['npm', 'test', '-w', '@example/shop'], ['node']],
    // Scripts can refer to each other without an end.
    [['npm', 'run', 'first'], ['node']],
  ];
  for (const [command, tools] of cases) {
    assert.deepEqual(commandTools(command, read), { tools, opaque: true, traced: false }, command.join(' '));
  }
});

test('a tool has one name', () => {
  assert.deepEqual(['NodeJS', 'golang', 'openjdk', 'terraform'].map(toolName), [
    'node',
    'go',
    'java',
    'terraform',
  ]);
});
