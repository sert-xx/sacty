import { basename, dirname, extname } from 'node:path';

import type { ProviderName } from '@sacty/contracts/config';
import { parseJson } from '@sacty/contracts/json';
import type { ClaudeRates, CodexRates, ModelPrice, PriceList, Pricing, Rates } from '@sacty/contracts/pricing';
import { TokenKind } from '@sacty/contracts/usage';
import { isObject } from '@sacty/domain/policy/shape';
import { excluded, openRoot, readRegular } from '@sacty/system/worktree';

import { at, wrong } from './load/decode.js';
import { resolvePath } from './load/location.js';
import { parseYaml } from './load/yaml.js';
import type { Node } from './load/yaml.js';
import { edition, sources, standardPrices } from './pricing/standard.js';

export interface PricingOptions {
  env: NodeJS.ProcessEnv;
  /** The names of the backends in the settings of the control process. */
  backends: readonly string[];
}

/** The kind of tokens by the name that an operator writes. */
type FieldKinds = Readonly<Record<string, TokenKind>>;

const maxFile = 64 * 1024;
/** Far above any price. It keeps every amount within the range of exact JSON numbers. */
const maxRate = 1_000_000;

const providers = ['codex', 'claude'] as const satisfies readonly ProviderName[];
const commonFields = {
  input: TokenKind.input,
  output: TokenKind.output,
  cached_input: TokenKind.cacheRead,
} as const;
/** The compiler requires exactly the names of the file format. A name of one provider is an error for the other. */
const fieldKinds: {
  readonly codex: Readonly<Record<keyof CodexRates, TokenKind>>;
  readonly claude: Readonly<Record<keyof ClaudeRates, TokenKind>>;
} = {
  codex: { ...commonFields, write_30m: TokenKind.cacheWriteShort, write_12h: TokenKind.cacheWriteLong },
  claude: { ...commonFields, write_5m: TokenKind.cacheWriteShort, write_1h: TokenKind.cacheWriteLong },
};

/**
 * The built-in prices with those of the operator. It opens at most one file and
 * never the network. An error names the place but never a rate, because the
 * prices of a contract can be confidential.
 */
export async function readPricing({ backends, env }: PricingOptions): Promise<Pricing> {
  const { SACTY_PRICING_FILE: file = '', SACTY_PRICING_JSON: json = '' } = env;
  if (file !== '' && json !== '') {
    throw new Error(
      'SACTY_PRICING_FILE と SACTY_PRICING_JSON は同時に指定できません。使う方だけを残してください',
    );
  }
  if (file === '' && json === '') return { edition, sources, common: standardPrices() };
  try {
    const root = file === '' ? fromJson(parseJson(json)) : parseYaml(await readText(resolvePath('', file)));
    return { edition, sources, ...applyPrices(root, backends) };
  } catch (error) {
    // Not the path, because the prices themselves can end up in the wrong variable.
    const place = file === '' ? 'SACTY_PRICING_JSON' : '単価ファイル（SACTY_PRICING_FILE）';
    const reason = error instanceof Error ? error.message : '単価の設定が不正です';
    throw new Error(`${place}: ${reason}`, { cause: error });
  }
}

async function readText(file: string): Promise<string> {
  if (excluded(file) || !['.yaml', '.yml'].includes(extname(file))) {
    throw new Error('専用の YAML ファイルを指定してください');
  }
  let data: Uint8Array;
  try {
    const root = await openRoot(dirname(file));
    try {
      ({ data } = await readRegular(root, basename(file), maxFile));
    } finally {
      await root.close();
    }
  } catch (error) {
    throw new Error(
      '読み取れません。場所と権限、リンクではない64 KiB以内のファイルであることを確認してください',
      { cause: error },
    );
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new Error('UTF-8 で保存してください');
  }
}

/** Both formats go through the same checks, so they cannot differ in their result. */
function fromJson(value: unknown): Node {
  if (Array.isArray(value)) return { kind: 'list', items: value.map(fromJson) };
  if (isObject(value)) {
    const fields = Object.entries(value).map(([name, item]): [string, Node] => [name, fromJson(item)]);
    return { kind: 'map', fields: new Map(fields) };
  }
  const scalar = value as string | number | boolean | null;
  return { kind: 'scalar', value: scalar, text: String(scalar ?? '') };
}

function applyPrices(root: Node, backends: readonly string[]): Pick<Pricing, 'backends' | 'common'> {
  const entries = known(root, '', ['version', 'prices', 'backends'], '項目');
  const find = (name: string): Node | undefined => entries.find(([written]) => written === name)?.[1];
  const version = find('version');
  if (version?.kind !== 'scalar' || version.value !== 1) throw new Error('version: 1 を指定してください');
  const prices = find('prices');
  const common = prices === undefined ? standardPrices() : override(standardPrices(), prices, 'prices');
  const separate = find('backends');
  if (separate === undefined) return { common };
  const lists = known(separate, 'backends', backends, '実行先');
  return {
    common,
    backends: Object.fromEntries(lists.map(([name, node, path]) => [name, override(common, node, path)])),
  };
}

/** A complete copy of the list with the written rates. Everything else in it stays as it was. */
function override(list: PriceList, node: Node, path: string): PriceList {
  const result = structuredClone(list);
  for (const [provider, models, place] of known(node, path, providers, '接続先')) {
    const prices = result[provider];
    for (const [model, fields, name] of known(models, place, Object.keys(prices), 'モデル')) {
      replaceRates(prices[model], fieldKinds[provider], fields, name);
    }
  }
  return result;
}

function replaceRates(price: ModelPrice, kinds: FieldKinds, node: Node, path: string): void {
  const { long_context: long } = price;
  const names = Object.keys(kinds);
  const replace = (rates: Rates, name: string, value: Node, place: string): void => {
    rates[kinds[name]] = readRate(value, place);
    price.overridden = true;
  };
  for (const [name, value, place] of known(node, path, long ? [...names, 'long'] : names, '項目')) {
    if (long === undefined || name !== 'long') {
      replace(price.rates, name, value, place);
      continue;
    }
    const rates: Rates = { ...long.rates };
    for (const entry of known(value, place, names, '項目')) replace(rates, ...entry);
    if (Object.keys(rates).length > 0) long.rates = rates;
  }
}

function readRate(node: Node, path: string): number {
  const value = node.kind === 'scalar' ? node.value : undefined;
  // The comparison also refuses .nan and .inf, which are numbers in YAML.
  if (typeof value !== 'number' || !(value >= 0 && value <= maxRate)) {
    throw wrong(path, ' 0 以上 100 万以下の数値（100 万トークンあたりの米ドル）');
  }
  // Without the sign of -0, which would show up in an amount.
  return Math.abs(value);
}

/**
 * The entries of a map that may only have these names. A blank value is an error
 * at every level. The built-in price would otherwise apply without any notice.
 */
function known<Name extends string>(
  node: Node,
  path: string,
  names: readonly Name[],
  kind: string,
): [name: Name, value: Node, path: string][] {
  if (node.kind !== 'map') throw wrong(path, '項目の集まり');
  return [...node.fields].map(([written, value]): [Name, Node, string] => {
    const place = at(path, written);
    const name = names.find((item) => item === written);
    if (name === undefined) {
      throw new Error(`${place} は使えません。使える${kind}は ${names.join('、')} です`);
    }
    return [name, value, place];
  });
}
