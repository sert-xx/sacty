import assert from 'node:assert/strict';
import test from 'node:test';

import type { Bundle, Environment } from '@sacty/contracts/config';
import { digest, sha256 } from '@sacty/contracts/digest';
import type { Choice } from '@sacty/contracts/job';
import { parseJson } from '@sacty/contracts/json';
import type { Pinned, Survey, Task } from '@sacty/contracts/task';
import { actions } from '@sacty/domain/task';

import { acceptChoice } from '../../src/engine/choice.js';
import { collect } from '../../src/engine/collect.js';
import { workerInput } from '../../src/engine/instructions.js';
import { prepare } from '../../src/engine/prepare.js';
import type { EngineDependencies } from '../../src/engine/turn.js';
import {
  attempt,
  candidate,
  createWorld,
  imageId,
  lint,
  named,
  result,
  unit,
  web,
} from './environment-support.js';

const light: Environment = { image: 'sacty-v2-demo:1', checks: [['light']], tools: { node: '24' } };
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
    method: 'agent',
  });
  // Neither the environment nor the empty source of the choice may be reused.
  assert.equal(next.workspace?.retire, true);
  assert.ok(!Object.hasOwn(next, 'manifest_digest'));

  const [pin, record] = change.objects ?? [];
  assert.deepEqual([pin.name, record.name], [`pin/${task.revision + 1}`, 'selection/choose']);
  assert.deepEqual(parseJson(Buffer.from(record.data).toString()), result({ choice }));
  assert.equal(next.pin_digest, sha256(pin.data));
  const settings = parseJson(Buffer.from(pin.data).toString()) as Pinned;
  assert.equal(settings.selection, undefined);
  assert.deepEqual(settings.environment, light);
  assert.deepEqual(settings.context, team);
  assert.deepEqual(settings.backend, { ...pinned.backend, image: light.image });
  assert.deepEqual(settings.project.checks, [unit, lint, ['light']]);
});

test('the record of the rules follows the choice', async () => {
  const record = { format: 'sacty-v1' as const, reader: 1, items: [], warnings: [] };
  const origins = ['https://example.com/team.git'];
  const { deps, task, turn } = choosing((pinned) => {
    assert.ok(pinned.selection);
    pinned.context_record = { ...record, reader: 2 };
    pinned.context_origins = ['https://example.com/base.git'];
    pinned.context_anonymous = true;
    Object.assign(pinned.selection.contexts.team, { record, origins });
  });
  const settingsAfter = async (name: string): Promise<Pinned> => {
    const { change } = await acceptChoice(deps, turn(task), result({ choice: { name, reason } }));
    const [pin] = change.objects ?? [];
    return parseJson(Buffer.from(pin.data).toString()) as Pinned;
  };
  const team = await settingsAfter('light');
  assert.deepEqual([team.context_record, team.context_origins], [record, origins]);
  // Otherwise, a repository that the operator had to grant would count as a public one.
  assert.equal(team.context_anonymous, undefined);
  // These rules came without a record, so that of the other option must not stand in for it.
  const base = await settingsAfter('web');
  assert.deepEqual([base.context_record, base.context_origins], [undefined, undefined]);

  const open = choosing(({ selection }) => {
    assert.ok(selection);
    Object.assign(selection.contexts.team, { origins, anonymous: true });
  });
  const reply = result({ choice: { name: 'light', reason } });
  const { change } = await acceptChoice(open.deps, open.turn(open.task), reply);
  const [pin] = change.objects ?? [];
  const chosen = parseJson(Buffer.from(pin.data).toString()) as Pinned;
  assert.deepEqual([chosen.context_origins, chosen.context_anonymous], [origins, true]);
});

test('a missing environment waits for a person, and the choice can be made afterwards', async () => {
  const world = choosing();
  const { deps, turn } = world;
  const usage = { input_tokens: 1200, output_tokens: 80 };
  const task = await world.keep({ ...world.task, usage });
  const choice = { name: '', reason: '版が決まりません', missing: ['使う Java の版', 'JDK 入りの環境の登録'] };
  const held = await acceptChoice(deps, turn(task), { choice, usage });
  assert.deepEqual([held.next.state, held.next.after, held.next.stage], ['cleaning', 'blocked', 'choose']);
  assert.equal(held.next.problem?.code, 'environment');
  assert.match(
    held.next.problem?.message ?? '',
    /版が決まりません。不足: 使う Java の版、JDK 入りの環境の登録。/,
  );
  // Without places to tell apart, there is nothing to divide.
  assert.doesNotMatch(held.next.problem?.message ?? '', /依頼を分け/);
  assert.match(held.change.event.detail, /入力 1200 \/ 出力 80 トークン/);
  // Nothing is used in its place.
  assert.deepEqual([held.next.environment, held.next.input], [task.environment, task.input]);
  assert.equal(held.next.pin_digest, task.pin_digest);
  assert.deepEqual(
    held.change.objects?.map(({ name }) => name),
    ['selection/choose'],
  );

  const blocked = await world.save(task, held);
  assert.ok(actions(blocked).includes('retry'));
  const again: Task = { ...blocked, state: 'running', active: attempt('again', 'choose') };
  const chosen = await acceptChoice(deps, turn(again), result({ choice: { name: 'light', reason } }));
  const queued = await world.save(blocked, chosen);
  assert.deepEqual([queued.state, queued.stage], ['queued', 'implement']);

  // From here on, only the chosen environment counts, also after a restart.
  const pinned = await deps.tasks.pinned(queued);
  const fixed = await prepare(deps, turn(queued, pinned));
  assert.equal(fixed?.change.event.kind, 'environment_ready');
  assert.deepEqual(fixed?.next.environment?.resolved, { reference: light.image, id: imageId });
});

test('a choice is told the needs and what a person has added since the last one', async () => {
  const { deps, keep, task: draft, turn, pinned } = choosing();
  const task = await keep(draft);
  const needs = [{ tool: 'java', version: '21', source: 'pom.xml' }];
  const answers = { 'direction-00000002': { question: '再開時の補足', answer: 'Java 21 を使います' } };
  const input = await workerInput(
    deps,
    turn({
      ...task,
      retries: 0,
      answers,
      amendments: [{ revision: 2, number: 2, after: '欠品も表示する' }],
      environment: { ...named, survey: { ...named.survey, languages: ['Java'], needs } },
    }),
    'choose',
    undefined,
  );
  assert.deepEqual([input.needs, input.languages, input.answers], [needs, ['Java'], answers]);
  assert.deepEqual(input.criteria, ['在庫がなければ 0 を表示する', '欠品も表示する']);
  assert.deepEqual(input.options, pinned.selection?.choices);
  assert.deepEqual([input.references, input.patch], [undefined, undefined]);
});

/** A task that may change two places with different tools. */
function placed(task: Task, unknown: Survey['unknown'] = {}): Task {
  const needs = [
    { tool: 'node', version: '>=24', source: 'apps/shop/package.json' },
    { tool: 'python', version: '>=3.12', source: 'tools/report/pyproject.toml' },
  ];
  const manifests = needs.map(({ source }) => source);
  return {
    ...task,
    input: { ...task.input, allowed_paths: ['apps/shop', 'tools/report'] },
    environment: { ...named, survey: { ...named.survey, manifests, needs, unknown } },
  };
}

test('a choice between places receives the needs of each and shows the chosen one', async () => {
  const { deps, keep, task: draft, turn } = choosing();
  const task = placed(await keep(draft));
  const input = await workerInput(deps, turn({ ...task, retries: 0 }), 'choose', undefined);
  assert.deepEqual(
    input.places?.map(({ path, needs }) => [path, needs?.map(({ tool }) => tool)]),
    [
      ['apps/shop', ['node']],
      ['tools/report', ['python']],
    ],
  );
  assert.deepEqual(input.needs, []);

  const accept = (choice: Choice) => acceptChoice(deps, turn(task), result({ choice }));
  const chosen = await accept({ name: 'light', reason, places: ['apps/shop'] });
  assert.equal(chosen.next.environment?.reason, `対象の場所: apps/shop。${reason}`);
  assert.match(chosen.change.event.detail, /対象の場所: apps\/shop。/);

  const missing = ['どちらの集計か'];
  const open = await accept({ name: '', reason: '集計が2か所にあります', missing, places: [] });
  assert.equal(open.next.after, 'blocked');
  assert.match(
    open.next.problem?.message ?? '',
    /対象の場所を依頼から決められません（候補: apps\/shop、tools\/report）。集計が2か所にあります。不足: /,
  );
  // A person has to say which place is meant. No environment and no division answers that.
  assert.doesNotMatch(open.next.problem?.message ?? '', /依頼を分け|登録と許可/);
  const both = await accept({ name: '', reason, missing, places: ['apps/shop', 'tools/report'] });
  // Nothing was chosen, so the places are not presented as settled.
  assert.match(both.next.problem?.message ?? '', /当たり得る場所: apps\/shop、tools\/report。/);
  assert.match(
    both.next.problem?.message ?? '',
    /まとめて変更する場合、.*候補はありません。.*運用者に登録と許可を頼んでください。/,
  );
  const one = await accept({ name: '', reason, missing, places: ['apps/shop'] });
  assert.match(one.next.problem?.message ?? '', /当たり得る場所: apps\/shop。/);
  assert.doesNotMatch(one.next.problem?.message ?? '', /依頼を分け/);

  await assert.rejects(accept({ name: 'light', reason, places: ['docs'] }), { code: 'invalid' });
  await assert.rejects(accept({ name: '', reason, missing, places: ['docs'] }), { code: 'invalid' });
  // An answer to a request without places says nothing about them.
  assert.equal((await accept({ name: 'light', reason })).next.environment?.reason, reason);
});

/** Two places whose versions of Node.js have nothing in common, and one without a definition. */
function divided(task: Task): Task {
  const needs = [
    { tool: 'node', version: '>=20.11 <21', source: 'apps/shop/package.json' },
    { tool: 'node', version: '>=22.12', source: 'apps/desk/package.json' },
  ];
  const manifests = needs.map(({ source }) => source);
  return {
    ...task,
    input: { ...task.input, allowed_paths: ['apps/shop', 'apps/desk', 'docs'] },
    environment: { ...named, survey: { ...named.survey, manifests, needs } },
  };
}

test('an environment that is known not to suit the chosen places is never used', async () => {
  const world = choosing(({ selection }) => {
    assert.ok(selection);
    selection.profiles.light = { ...light, tools: { node: '22.14.0' } };
  });
  const { deps, turn } = world;
  const usage = { input_tokens: 900, output_tokens: 60 };
  const task = await world.keep({ ...divided(world.task), usage });
  const claim = '両方の画面に必要な版を満たします';
  const answer = (...places: string[]) => result({ choice: { name: 'light', reason: claim, places } });

  // The way of the product, which also decides whether a result is requested again.
  const held = await collect(deps as EngineDependencies, turn(task), answer('apps/shop', 'apps/desk'));
  assert.deepEqual([held.next.after, held.next.stage, held.next.retries], ['blocked', 'choose', 0]);
  assert.equal(held.next.problem?.code, 'environment');
  const message = held.next.problem?.message ?? '';
  assert.match(message, /作業環境 light は、.*使いません。対象の場所: apps\/shop、apps\/desk。/);
  assert.match(
    message,
    /合わない条件: node >=20\.11 <21（apps\/shop\/package\.json）に対して登録は 22\.14\.0。/,
  );
  // The checks run scripts of the project, so nobody knows whether they suit a single place.
  assert.match(message, /運用者に登録と許可を頼んでください。場所ごとに依頼を分けるのは、.*確かめてから/);
  // The answer claims the opposite, so it is only kept in the record.
  assert.ok(!message.includes(claim));
  assert.deepEqual([held.next.environment, held.next.input], [task.environment, task.input]);
  assert.equal(held.next.pin_digest, task.pin_digest);
  assert.deepEqual(
    held.change.objects?.map(({ name }) => name),
    ['selection/choose'],
  );

  // A person can narrow the request down, and the same options are still there.
  const blocked = await world.save(task, held);
  assert.ok(actions(blocked).includes('retry'));
  const again: Task = { ...blocked, state: 'running', active: attempt('again', 'choose') };
  const narrowed = await acceptChoice(deps, turn(again), answer('apps/desk'));
  assert.deepEqual([narrowed.next.after, narrowed.next.stage], ['queued', 'implement']);
  assert.equal(narrowed.next.environment?.reason, `対象の場所: apps/desk。${claim}`);

  const single = await acceptChoice(deps, turn(again), answer('apps/shop'));
  assert.equal(single.next.after, 'blocked');
  assert.doesNotMatch(single.next.problem?.message ?? '', /依頼を分け/);
  assert.match(single.next.problem?.message ?? '', /運用者に登録と許可を頼んでください。/);
  // A change of the documents there does not need the tools.
  assert.match(single.next.problem?.message ?? '', /作業環境 light を指定して新しく依頼できます。/);
});

test('a refused choice only offers a way that the registration supports', async () => {
  const advice = async (
    checks: string[][],
    web: Environment['tools'],
    light: Environment['tools'],
  ): Promise<string> => {
    const { deps, task, turn } = choosing(({ selection }) => {
      assert.ok(selection);
      selection.checks = checks;
      selection.profiles = { web: { image: 'web:1', tools: web }, light: { image: 'light:1', tools: light } };
    });
    const reply = result({ choice: { name: 'light', reason, places: ['apps/shop', 'tools/report'] } });
    const { next } = await acceptChoice(deps, turn(placed(task)), reply);
    assert.equal(next.after, 'blocked');
    return next.problem?.message ?? '';
  };
  const node = { node: '24.11.0' };
  const python = { python: '3.13.1' };
  const neutral = [['git', 'diff', '--check']];
  const register = /運用者に登録と許可を頼んでください。/;
  const divide = /場所ごとに依頼を分けて進められる見込み/;

  const other = await advice(neutral, { ...node, ...python }, node);
  assert.match(other, /候補の web にそろっています。依頼に合えば、その作業環境を指定して/);
  assert.doesNotMatch(other, register);

  const parts = await advice(neutral, python, node);
  assert.match(parts, register);
  assert.match(parts, divide);
  // This check runs for each part, so the part without its tool could not go on alone.
  const tied = await advice([['node', '--test']], python, node);
  assert.match(tied, register);
  assert.doesNotMatch(tied, divide);
  // Nothing suits the second place, whether or not the request is divided.
  assert.doesNotMatch(await advice(neutral, node, node), divide);
});

/** Two places below a common definition. Only the second one has another one of its own. */
function below(task: Task): Task {
  const needs = [
    { tool: 'make', source: '検証 1' },
    { tool: 'node', version: '>=22', source: 'package.json' },
    { tool: 'go', version: '>=1.24', source: 'server/go.mod' },
  ];
  return {
    ...task,
    input: { ...task.input, allowed_paths: ['screen', 'server'] },
    environment: {
      ...named,
      survey: { ...named.survey, manifests: ['package.json', 'server/go.mod'], needs },
    },
  };
}

test('a version above all of the chosen places has to suit, but does not stop other work', async () => {
  const accept = async (tools: Environment['tools'], places?: string[]) => {
    const { deps, task, turn } = choosing(({ selection }) => {
      assert.ok(selection);
      selection.profiles.light = { ...light, tools };
    });
    const reply = result({ choice: { name: 'light', reason, ...(places && { places }) } });
    const { next } = await acceptChoice(deps, turn(below(task)), reply);
    return { after: next.after, message: next.problem?.message ?? next.environment?.reason ?? '' };
  };
  const both = ['screen', 'server'];
  const go = { make: '4.4.1', go: '1.24.1' };
  const conflict = 'node >=22（package.json）に対して登録は 20.18.1';

  const older = await accept({ ...go, node: '20.18.1' }, both);
  assert.equal(older.after, 'blocked');
  assert.ok(older.message.includes(`登録と合わない条件: ${conflict}。`), older.message);
  assert.deepEqual(await accept({ ...go, node: '22.14.0' }, both), {
    after: 'queued',
    message: `対象の場所: screen、server。${reason}`,
  });

  // Nobody can tell whether the place in question uses the tool, so the fact is only shown.
  for (const places of [['server'], undefined]) {
    const { after, message } = await accept({ ...go, node: '20.18.1' }, places);
    assert.equal(after, 'queued');
    assert.ok(message.endsWith(`今回の変更に必要かは確認できていません: ${conflict}。`), message);
  }
  // A change can do without a tool that is only known from above.
  const without = await accept(go, both);
  assert.equal(without.after, 'queued');
  assert.match(without.message, /必要かは確認できていません: node >=22（package\.json）。$/);
  assert.deepEqual(await accept(go, ['server']), { after: 'queued', message: `対象の場所: server。${reason}` });
});

test('a choice goes on unless a chosen place is known to need something else', async () => {
  const outcome = async (tools: Environment['tools'], places?: string[]): Promise<string | undefined> => {
    const { deps, task, turn } = choosing(({ selection }) => {
      assert.ok(selection);
      selection.profiles.light = { ...light, tools };
    });
    const reply = result({ choice: { name: 'light', reason, ...(places && { places }) } });
    return (await acceptChoice(deps, turn(divided(task)), reply)).next.after;
  };
  const both = ['apps/shop', 'apps/desk'];
  assert.equal(await outcome({ node: '22.14.0' }, both), 'blocked');
  // The version of another place does not matter, and neither does a place that states nothing.
  assert.equal(await outcome({ node: '22.14.0' }, ['apps/desk', 'docs']), 'queued');
  assert.equal(await outcome({ node: '22.14.0' }, ['docs']), 'queued');
  // What nobody has registered is unknown, which is not the same as unsuitable.
  assert.equal(await outcome(undefined, both), 'queued');
  assert.equal(await outcome({ node: '' }, both), 'queued');
  // An answer without places leaves open what it is about.
  assert.equal(await outcome({ node: '22.14.0' }), 'queued');
});

test('a choice shows what is unconfirmed, whatever the answer claims', async () => {
  const { deps, task: draft, turn } = choosing();
  const node = 'node >=24（apps/shop/package.json）';
  const python = 'python >=3.12（tools/report/pyproject.toml）';
  // The survey names a tool without a version once, even if both places use it.
  const make = 'make（tools/report/Makefile）';
  const task = placed(draft, { web: [node, python, make], light: [node] });
  const claim = '必要な道具を備えています';
  const reasonFor = async (chosen: Task, name: string, places?: string[]): Promise<string | undefined> => {
    const reply = result({ choice: { name, reason: claim, ...(places && { places }) } });
    return (await acceptChoice(deps, turn(chosen), reply)).next.environment?.reason;
  };
  const unlisted = 'この環境には道具の登録がないため、入っている道具は未確認です。';
  const shop = '対象の場所: apps/shop。';

  assert.equal(
    await reasonFor(task, 'web', ['apps/shop']),
    `${shop}${claim}。${unlisted}確認できていない道具や版: ${node}、${make}。`,
  );
  // The tools of this environment are listed, so only a single version is open.
  assert.equal(
    await reasonFor(task, 'light', ['apps/shop']),
    `${shop}${claim}。確認できていない道具や版: ${node}。`,
  );
  // Without a place in the answer, nothing can be left out.
  assert.equal(
    await reasonFor(task, 'web'),
    `${claim}。${unlisted}確認できていない道具や版: ${node}、${python}、${make}。`,
  );
  // The survey can be silent about an environment that nobody has described.
  assert.equal(await reasonFor(draft, 'web'), `${claim}。${unlisted}`);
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
