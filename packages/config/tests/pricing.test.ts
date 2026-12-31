import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { PriceFile, PriceOverrides, Pricing, Rates } from '@sacty/contracts/pricing';

import { builtinAgents } from '../src/builtin.js';
import { readPricing } from '../src/pricing.js';

const backends = ['local', 'private'];
const read = (env: NodeJS.ProcessEnv): Promise<Pricing> => readPricing({ backends, env });
const json = (value: unknown): Promise<Pricing> => read({ SACTY_PRICING_JSON: JSON.stringify(value) });

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-pricing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** In the order of the public price lists: input, read, short write, long write, output. */
const row = (rates: Rates): (number | undefined)[] => [
  rates.input,
  rates.cache_read,
  rates.cache_write_short,
  rates.cache_write_long,
  rates.output,
];

test('without any setting, the built-in prices apply', async () => {
  const { backends: separate, common, edition, sources } = await read({});
  const listed = Object.values(common).flatMap((models) =>
    Object.entries(models).map(([name, { rates }]) => [name, row(rates)]),
  );
  assert.deepEqual(Object.fromEntries(listed), {
    'gpt-6.1-sol': [2, 0.1, 2.5, 5, 10],
    'gpt-6.1-terra': [1, 0.05, 1.25, 2.5, 5],
    'gpt-6-luna': [0.1, 0.01, 0.125, 0.25, 0.5],
    'claude-opus-5-6': [4, 0.2, 5, 8, 20],
    'claude-sonnet-5-6': [2, 0.1, 2.5, 4, 10],
  });
  for (const [model, price] of Object.entries(common.codex)) {
    assert.deepEqual(price.long_context, { above: 272_000, input_factor: 2, output_factor: 1.5 });
    // Either the page of the model or a source that names it gives the condition.
    const cited = sources[edition].some(
      ({ terms, url }) => terms.includes('272,000') && (url.endsWith(`/${model}`) || terms.includes(model)),
    );
    assert.ok(cited, model);
  }
  for (const price of Object.values(common.claude)) assert.equal('long_context' in price, false);
  assert.equal(separate, undefined);
  assert.doesNotMatch(JSON.stringify(common), /overridden/);

  for (const provider of ['codex', 'claude']) {
    const own = sources[edition].filter((source) => source.provider === provider);
    assert.ok(own.length > 0, provider);
    for (const { confirmed, terms, url } of own) {
      assert.match(url, /^https:\/\//);
      assert.match(confirmed, /^\d{4}-\d{2}-\d{2}$/);
      assert.notEqual(terms, '');
    }
  }
});

test('every built-in agent has a price', async () => {
  const { common } = await read({});
  for (const provider of ['codex', 'claude'] as const) {
    for (const { model = '' } of Object.values(builtinAgents({ [provider]: { auth: { mode: 'api-key' } } }))) {
      assert.ok(Object.hasOwn(common[provider], model), model);
    }
  }
});

test('a file and JSON give the same prices, and only the written rates change', async (t) => {
  const file = join(await tempDir(t), 'prices.yaml');
  await writeFile(
    file,
    `version: 1
prices:
  codex:
    gpt-6.1-terra: {input: 0.8, output: 4}
backends:
  private:
    claude:
      claude-opus-5-6: {input: 3.2, output: 16}
`,
  );
  const pricing = await read({ SACTY_PRICING_FILE: file });
  const same = await json({
    version: 1,
    prices: { codex: { 'gpt-6.1-terra': { input: 0.8, output: 4 } } },
    backends: { private: { claude: { 'claude-opus-5-6': { input: 3.2, output: 16 } } } },
  });
  assert.deepEqual(pricing, same);

  const standard = await read({});
  const { backends: lists = {}, common } = pricing;
  const { private: separate, ...others } = lists;
  assert.deepEqual(others, {});
  const terra = common.codex['gpt-6.1-terra'];
  assert.deepEqual([row(terra.rates), terra.overridden], [[0.8, 0.05, 1.25, 2.5, 4], true]);
  assert.deepEqual(common.claude, standard.common.claude);
  assert.deepEqual(common.codex['gpt-6.1-sol'], standard.common.codex['gpt-6.1-sol']);
  // The list of a backend is complete, with the common rates in it.
  assert.deepEqual(separate.codex, common.codex);
  const opus = separate.claude['claude-opus-5-6'];
  assert.deepEqual([row(opus.rates), opus.overridden], [[3.2, 0.2, 5, 8, 16], true]);
  assert.equal(pricing.edition, standard.edition);
});

test('each written name stands for one kind of tokens', async () => {
  const file: PriceFile = {
    version: 1,
    prices: {
      codex: { 'gpt-6-luna': { input: 1, cached_input: 2, write_30m: 3, write_12h: 4, output: 5 } },
      claude: { 'claude-sonnet-5-6': { input: 6, cached_input: 7, write_5m: 8, write_1h: 9, output: 10 } },
    },
  };
  const { common } = await json(file);
  assert.deepEqual(row(common.codex['gpt-6-luna'].rates), [1, 2, 3, 4, 5]);
  assert.deepEqual(row(common.claude['claude-sonnet-5-6'].rates), [6, 7, 8, 9, 10]);
});

test('a backend precedes the common prices for each rate, and zero is a price', async () => {
  type Written = NonNullable<PriceOverrides['codex']>[string];
  const terra = (rates: Written): PriceOverrides => ({ codex: { 'gpt-6.1-terra': rates } });
  const file: PriceFile = {
    version: 1,
    prices: terra({ input: 0.8, output: 4, long: { input: 1.5, cached_input: 0 } }),
    backends: { local: {}, private: terra({ input: 0, long: { input: 1.2, write_12h: 6 } }) },
  };
  const { backends: lists = {}, common } = await json(file);
  assert.deepEqual(lists.local, common);
  const own = lists.private.codex['gpt-6.1-terra'];
  assert.deepEqual(row(own.rates), [0, 0.05, 1.25, 2.5, 4]);
  assert.deepEqual(own.long_context, {
    above: 272_000,
    input_factor: 2,
    output_factor: 1.5,
    rates: { input: 1.2, cache_read: 0, cache_write_long: 6 },
  });
  // The other lists do not change along with it.
  assert.deepEqual(common.codex['gpt-6.1-terra'].long_context?.rates, { input: 1.5, cache_read: 0 });
  assert.equal('rates' in (common.codex['gpt-6.1-sol'].long_context ?? {}), false);
});

test('only a written rate marks a model as replaced', async () => {
  const model = async (rates: unknown) =>
    (await json({ version: 1, prices: { codex: { 'gpt-6.1-sol': rates } } })).common.codex['gpt-6.1-sol'];
  const standard = (await read({})).common.codex['gpt-6.1-sol'];
  assert.deepEqual(await model({}), standard);
  assert.deepEqual(await model({ long: {} }), standard);
  assert.equal((await model({ long: { output: 12 } })).overridden, true);
  assert.deepEqual(row((await model({ long: { output: 12 } })).rates), row(standard.rates));
});

test('a mistake stops the start and names its place, but not a rate', async () => {
  const codex = (model: string, rates: unknown): object => ({
    version: 1,
    prices: { codex: { [model]: rates } },
  });
  const terra = (rates: unknown): object => codex('gpt-6.1-terra', rates);
  const sonnet = (rates: unknown): object => ({
    version: 1,
    backends: { private: { claude: { 'claude-sonnet-5-6': rates } } },
  });
  const cases: [value: unknown, expected: RegExp][] = [
    [[], /設定 には項目の集まり/],
    [{}, /version: 1/],
    [{ version: 2 }, /version: 1/],
    [{ version: 1, models: {} }, /models は使えません/],
    [{ version: 1, prices: null }, /prices には項目の集まり/],
    [{ version: 1, prices: { openai: {} } }, /prices\.openai は使えません.*codex、claude/],
    [codex('gpt-6.1', {}), /prices\.codex\.gpt-6\.1 は使えません.*gpt-6\.1-sol/],
    [codex('claude-opus-5-6', {}), /prices\.codex\.claude-opus-5-6 は使えません/],
    [{ version: 1, backends: { other: {} } }, /backends\.other は使えません.*local、private/],
    [terra({ write_5m: 77.125 }), /prices\.codex\.gpt-6\.1-terra\.write_5m は使えません.*write_30m/],
    [terra({ cache_read: 77.125 }), /gpt-6\.1-terra\.cache_read は使えません.*cached_input/],
    [terra({ long: { long: {} } }), /gpt-6\.1-terra\.long\.long は使えません/],
    [terra({ long: 77.125 }), /gpt-6\.1-terra\.long には項目の集まり/],
    [terra({ long: { input: -77.125 } }), /gpt-6\.1-terra\.long\.input には 0 以上/],
    [sonnet({ write_12h: 77.125 }), /backends\.private\.claude\.claude-sonnet-5-6\.write_12h は使えません/],
    [sonnet({ long: {} }), /claude-sonnet-5-6\.long は使えません/],
    ...[-77.125, 77_125_000, '77.125', null, true, [77.125], {}].map((rate): [unknown, RegExp] => [
      terra({ input: rate }),
      /prices\.codex\.gpt-6\.1-terra\.input には 0 以上/,
    ]),
  ];
  for (const [value, expected] of cases) {
    await assert.rejects(
      json(value),
      (error) =>
        error instanceof Error &&
        error.message.startsWith('SACTY_PRICING_JSON: ') &&
        expected.test(error.message) &&
        !error.message.includes('77'),
      JSON.stringify(value),
    );
  }
});

test('text that is ambiguous or no number is refused in both formats', async (t) => {
  const file = join(await tempDir(t), 'prices.yaml');
  const model = (rates: string): string => `version: 1\nprices: {codex: {gpt-6.1-terra: {${rates}}}}\n`;
  for (const [text, expected] of [
    [model('input: 1, input: 77.125'), /重複した項目.*2 行目/],
    [model('input: .nan'), /input には 0 以上/],
    [model('input: .inf'), /input には 0 以上/],
    [model('input:'), /input には 0 以上/],
    ['version: 1\nprices:\n', /prices には項目の集まり/],
    ['# version: 1\n', /内容がありません/],
  ] as const) {
    await writeFile(file, text);
    await assert.rejects(
      read({ SACTY_PRICING_FILE: file }),
      (error) =>
        error instanceof Error &&
        error.message.startsWith('単価ファイル（SACTY_PRICING_FILE）: ') &&
        expected.test(error.message) &&
        !error.message.includes('77'),
      text,
    );
  }
  await assert.rejects(read({ SACTY_PRICING_JSON: '{"version": 1, "version": 1}' }), /重複した項目/);
  await assert.rejects(read({ SACTY_PRICING_JSON: '{"version": 77' }), /JSONの形式が不正です$/);
});

test('one source at most is read, and it must be a regular YAML file', async (t) => {
  const dir = await tempDir(t);
  const file = join(dir, 'prices.yaml');
  await writeFile(file, 'version: 1\n');
  const text = '{"version": 1}';
  await assert.rejects(
    read({ SACTY_PRICING_FILE: file, SACTY_PRICING_JSON: text }),
    /SACTY_PRICING_FILE と SACTY_PRICING_JSON は同時に指定できません/,
  );
  const standard = await read({});
  assert.deepEqual(await read({ SACTY_PRICING_FILE: '', SACTY_PRICING_JSON: '' }), standard);
  assert.deepEqual(await read({ SACTY_PRICING_FILE: file, SACTY_PRICING_JSON: '' }), standard);

  await symlink(file, join(dir, 'link.yaml'));
  for (const name of ['link.yaml', 'missing.yaml']) {
    await assert.rejects(read({ SACTY_PRICING_FILE: join(dir, name) }), /読み取れません/, name);
  }
  for (const name of ['prices.json', '.env.yaml']) {
    await assert.rejects(read({ SACTY_PRICING_FILE: join(dir, name) }), /専用の YAML/, name);
  }
  // Prices in the wrong variable are not repeated.
  await assert.rejects(read({ SACTY_PRICING_FILE: '{"version": 1, "prices": 77.125}' }), (error) => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(`${error.message} ${String(error.cause)}`, /77/);
    return true;
  });
});
