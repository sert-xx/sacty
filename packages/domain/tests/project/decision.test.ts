import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Environment } from '@sacty/contracts/config';
import type { Option, ToolNeed } from '@sacty/contracts/job';

import {
  conflictingNeeds,
  decideEnvironment,
  matchTools,
  type Need,
  type Requirements,
} from '../../src/project.js';

const environments: Record<string, Environment> = {
  nodejs: { image: 'nodejs:1', tools: { nodejs: '24.11.0' } },
  browser: { image: 'browser:1', tools: { node: '24.11.0', playwright: '1.61.0' } },
  go: { image: 'go:1', tools: { go: '1.26' } },
  custom: { image: 'custom:1' },
};
const node: ToolNeed = { tool: 'node', version: '>=24', source: 'package.json' };
const browser: ToolNeed = { tool: 'playwright', source: 'apps/web/package.json' };
const go: ToolNeed = { tool: 'go', version: '>=1.25', source: 'go.mod' };

const options = (...names: string[]): Option[] => names.map((name) => ({ name, context: 'base' }));
const needs = (changes: Partial<Requirements>): Requirements => ({
  required: [],
  likely: [],
  open: [],
  ...changes,
});

test('a tool that is not listed is lacking, but without any list nothing is known', () => {
  const lists: [tools: Environment['tools'], lacking: string[], unknown: string[]][] = [
    [{ node: '24.1' }, [], []],
    [{ node: '22' }, ['node >=24（package.json）に対して登録は 22'], []],
    [{ go: '1.26' }, ['node >=24（package.json）'], []],
    [{ node: '' }, [], ['node >=24（package.json）']],
    [undefined, [], ['node >=24（package.json）']],
  ];
  for (const [tools, lacking, unknown] of lists) {
    assert.deepEqual(matchTools(tools, [node]), { lacking, unknown, unconfirmed: [] });
  }
});

test('a version that the project does not fix is reported, but changes no order', () => {
  const range: Need = { tool: 'playwright', version: '^1.55.0', source: 'package.json', unconfirmed: true };
  const text = 'playwright ^1.55.0（package.json）';
  assert.deepEqual(matchTools({ playwright: '1.61.0' }, [range]), {
    lacking: [],
    unknown: [],
    unconfirmed: [text],
  });
  // The limit still counts.
  assert.equal(matchTools({ playwright: '1.50.0' }, [range]).lacking.length, 1);

  const candidates = options('nodejs', 'browser', 'custom');
  const decision = decideEnvironment(candidates, environments, needs({ required: [node, range] }));
  assert.deepEqual([decision.name, decision.method], ['browser', 'rule']);
  assert.ok(decision.reason?.endsWith(`使う版を確認できません: ${text}`), decision.reason);
});

test('only a stated version that is known not to fit is a conflict', () => {
  const older: ToolNeed = { tool: 'node', version: '>=20.11 <21', source: 'a/package.json' };
  const guessed: ToolNeed = { tool: 'python', source: 'a/count.py' };
  const locked: ToolNeed = { ...browser, version: '1.61.0' };
  const cases: [tools: Environment['tools'], needs: ToolNeed[], conflicts: string[]][] = [
    [
      { node: '22.14.0' },
      [older, { ...node, version: '>=22.12' }],
      ['node >=20.11 <21（a/package.json）に対して登録は 22.14.0'],
    ],
    // A list without the tool says that it is not there.
    [{ node: '24.1' }, [node, go], ['go >=1.25（go.mod）']],
    [{ node: '24.1' }, [guessed, browser, locked], []],
    [{ playwright: '1.50.0' }, [locked], []],
    // Neither a missing list nor an unknown or partial version contradicts anything.
    [undefined, [older], []],
    [{ node: '' }, [older], []],
    [{ node: '20' }, [older], []],
  ];
  for (const [tools, stated, conflicts] of cases) {
    assert.deepEqual(conflictingNeeds(tools, stated), conflicts);
  }
});

test('a version above the places only conflicts with another version of the same tool', () => {
  const conflicts = (tools: Environment['tools'], needs: ToolNeed[] = []) =>
    conflictingNeeds(tools, needs, [node, browser]);
  const older = 'node >=24（package.json）に対して登録は 22.14.0';
  // A registered tool can have another name than in the definition.
  assert.deepEqual(conflicts({ nodejs: '22.14.0' }), [older]);
  assert.deepEqual(conflicts({ node: '22.14.0' }, [go]), ['go >=1.25（go.mod）', older]);
  assert.deepEqual(conflicts({ node: '24.1' }), []);
  // The work can do without a tool that is not there, and an open version contradicts nothing.
  const harmless: Environment['tools'][] = [{ go: '1.26' }, { node: '' }, undefined];
  for (const tools of harmless) assert.deepEqual(conflicts(tools), []);
});

test('a test tool that no check uses is only mentioned', () => {
  const requirements = needs({ required: [node], unused: [browser] });
  const light = decideEnvironment(options('nodejs', 'browser'), environments, requirements);
  assert.equal(light.name, 'nodejs');
  assert.match(light.reason ?? '', /必須検証で使わない.*playwright（apps\/web\/package\.json）/);
  const complete = decideEnvironment(options('browser', 'nodejs'), environments, requirements);
  assert.equal(complete.name, 'browser');
  assert.doesNotMatch(complete.reason ?? '', /必須検証で使わない/);
});

test('the first environment with every tool is used', () => {
  const decide = (likely: ToolNeed[], ...names: string[]) =>
    decideEnvironment(options(...names), environments, needs({ likely })).name;
  assert.equal(decide([node], 'nodejs', 'browser'), 'nodejs');
  assert.equal(decide([node], 'browser', 'nodejs'), 'browser');
  assert.equal(decide([node, browser], 'nodejs', 'browser'), 'browser');
  assert.equal(decide([go], 'nodejs', 'go'), 'go');
  // A later one without a list cannot be better than one that has everything.
  assert.equal(decide([node], 'nodejs', 'custom'), 'nodejs');
  const required = needs({ required: [node] });
  const { method, reason = '' } = decideEnvironment(options('nodejs', 'browser'), environments, required);
  assert.equal(method, 'rule');
  assert.match(reason, /node >=24（package\.json）/);
});

test('a request or a single candidate needs no comparison, but keeps what is lacking', () => {
  const requirements = needs({ likely: [go], open: ['不明な点'] });
  const single = decideEnvironment(options('nodejs'), environments, requirements);
  assert.deepEqual([single.name, single.method], ['nodejs', 'single']);
  assert.match(single.reason ?? '', /不足.*go >=1\.25（go\.mod）.*分かりませんでした: 不明な点$/);

  const requested = decideEnvironment(options('go', 'nodejs'), environments, requirements, 'nodejs');
  assert.deepEqual([requested.name, requested.method], ['nodejs', 'requested']);
  assert.match(requested.reason ?? '', /不足.*go >=1\.25（go\.mod）.*分かりませんでした: 不明な点$/);
  assert.throws(() => decideEnvironment(options('go'), environments, requirements, 'nodejs'), /ありません/);
  assert.throws(() => decideEnvironment([], environments, requirements), /ありません/);
});

test('the same open question about every candidate leaves the order in force', () => {
  const pinned: ToolNeed = { tool: 'node', version: '22', source: '.nvmrc' };
  const likely = needs({ likely: [pinned] });
  const { name, reason = '' } = decideEnvironment(options('nodejs', 'browser'), environments, likely);
  assert.equal(name, 'nodejs');
  assert.match(reason, /確認できません.*node 22（\.nvmrc）/);

  const older = { ...environments, older: { image: 'older:1', tools: { node: '22.1.0' } } };
  const better = decideEnvironment(options('nodejs', 'older'), older, likely);
  assert.equal(better.name, 'older');
});

test('places with different versions are not decided by the newest environment', () => {
  const lines: Record<string, Environment> = {
    old: { image: 'old:1', tools: { node: '20.19.0' } },
    recent: { image: 'recent:1', tools: { node: '24.11.0' } },
  };
  const places: Need[] = [
    { tool: 'node', version: '20', source: 'a/.nvmrc' },
    { tool: 'node', version: '24', source: 'b/.nvmrc' },
  ];
  // The first one is known to suit one place, the second one only the other.
  const { undecided = [] } = decideEnvironment(options('old', 'recent'), lines, needs({ likely: places }));
  assert.match(undecided.join('\n'), /^old: .*node 24（b\/\.nvmrc）.*\nrecent: .*node 20（a\/\.nvmrc）$/);
});

test('whatever the facts do not settle is left to the request', () => {
  const undecided = (requirements: Requirements, ...candidates: Option[]): string => {
    const decision = decideEnvironment(candidates, environments, requirements);
    assert.equal(decision.name, undefined);
    return decision.undecided?.join() ?? '';
  };
  const known = needs({ likely: [node] });
  // The preferred environment is not passed over because its tools are not listed.
  assert.match(undecided(known, ...options('custom', 'nodejs')), /custom .*登録されていません/);
  assert.match(undecided(needs({ likely: [node, go] }), ...options('nodejs', 'go')), /nodejs: .*go: /);
  assert.match(undecided(needs({}), ...options('nodejs', 'go')), /見つかりません/);
  assert.equal(undecided({ ...known, open: ['検証 1'] }, ...options('nodejs', 'browser')), '検証 1');
  const [first] = options('nodejs');
  assert.match(undecided(known, first, { name: 'browser', context: 'team' }), /規約/);
});
