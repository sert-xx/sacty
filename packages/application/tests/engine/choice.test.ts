import assert from 'node:assert/strict';
import test from 'node:test';

import type { Bundle, Environment } from '@sacty/contracts/config';
import { digest, sha256 } from '@sacty/contracts/digest';
import { parseJson } from '@sacty/contracts/json';
import type { Pinned } from '@sacty/contracts/task';

import { acceptChoice } from '../../src/engine/choice.js';
import { attempt, candidate, createWorld, lint, named, result, unit, web } from './environment-support.js';

const light: Environment = { image: 'sacty-v2-demo:1', checks: [['light']] };
const team: Bundle = { implement: { rules: [{ source: 'team', text: '短く書く' }], skills: {} } };
const reason = '軽い変更のため';

function choosing(adjust: (pinned: Pinned) => void = () => {}) {
  const world = createWorld((pinned) => {
    pinned.backend.image = 'worker';
    pinned.selection = {
      then: 'implement',
      choices: [
        { name: 'web', context: 'base' },
        { name: 'light', context: 'team' },
      ],
      profiles: { web, light },
      contexts: {
        base: { stages: {}, digest: digest({}) },
        team: { stages: team, digest: digest(team) },
      },
      checks: [unit, lint],
    };
    adjust(pinned);
  });
  const active = attempt('choose', 'choose');
  const task = world.draft({
    state: 'running',
    stage: 'choose',
    environment: named,
    active,
    workspace: { spec: active.spec, loaded: true, expires: 1 },
    manifest_digest: 'empty',
    retries: 1,
  });
  return { ...world, task };
}

test('a choice brings in only what was fixed at intake', async () => {
  const { deps, task, turn, pinned } = choosing();
  const before = structuredClone(task);
  const choice = { name: 'light', reason };
  const { next, change } = await acceptChoice(deps, turn(task), result({ choice }));
  assert.deepEqual(task, before);

  assert.deepEqual([next.state, next.after, next.stage, next.retries], ['cleaning', 'queued', 'implement', 0]);
  assert.deepEqual([next.input.environment, next.input.context], ['light', 'team']);
  assert.equal(next.context_digest, digest(team));
  assert.equal(next.demo, true);
  assert.deepEqual(next.environment, {
    ...named,
    name: 'light',
    image: light.image,
    reason,
    chosen_by_orchestrator: true,
  });
  // Neither the environment nor the empty source of the choice may be reused.
  assert.equal(next.workspace?.retire, true);
  assert.ok(!Object.hasOwn(next, 'manifest_digest'));

  const [pin, record] = change.objects ?? [];
  assert.deepEqual([pin.name, record.name], [`pin/${task.revision + 1}`, 'selection']);
  assert.equal(next.pin_digest, sha256(pin.data));
  const settings = parseJson(Buffer.from(pin.data).toString()) as Pinned;
  assert.equal(settings.selection, undefined);
  assert.deepEqual(settings.environment, light);
  assert.deepEqual(settings.context, team);
  assert.deepEqual(settings.backend, { ...pinned.backend, image: light.image });
  assert.deepEqual(settings.project.checks, [unit, lint, ['light']]);
});

test('an unknown choice is requested again and damaged options stop the task', async () => {
  const { deps, task, turn } = choosing();
  for (const reply of [{ choice: { name: 'unregistered', reason } }, {}]) {
    await assert.rejects(acceptChoice(deps, turn(task), result(reply)), { code: 'invalid' });
  }

  const reply = result({ choice: { name: 'light', reason } });
  await assert.rejects(acceptChoice(deps, turn({ ...task, candidate }), reply), { code: 'snapshot' });
  const damaged = choosing(({ selection }) => {
    assert.ok(selection);
    selection.contexts.team.digest = 'other';
  });
  await assert.rejects(acceptChoice(deps, damaged.turn(damaged.task), reply), { code: 'snapshot' });
  const decided = choosing((pinned) => delete pinned.selection);
  await assert.rejects(acceptChoice(deps, decided.turn(decided.task), reply), { code: 'snapshot' });
});
