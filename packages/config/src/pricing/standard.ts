import type { LongContext, ModelPrice, PriceList, PriceSource, Rates } from '@sacty/contracts/pricing';

/**
 * Names the list below. Every change of a rate or a condition needs a new name.
 * Keep the sources of the earlier ones, because stored amounts still refer to them.
 */
export const edition = '2026-12-30';

/** The day on which a person compared the list with the pages below. */
const confirmed = '2026-12-30';

export const sources: Record<string, PriceSource[]> = {
  [edition]: [
    {
      provider: 'codex',
      url: 'https://developers.openai.com/api/docs/pricing/',
      confirmed,
      terms:
        '標準 API のテキスト料金。通常の入力、キャッシュの読み取りと書き込み、出力。gpt-6-luna の長文の単価と、長文になる境目（キャッシュを含む全入力が 272,000 トークン超）も、この一覧による。地域料金、優先料金、ツールの加算を含まない',
    },
    ...['gpt-6.1-sol', 'gpt-6.1-terra'].map((model) => ({
      provider: 'codex' as const,
      url: `https://developers.openai.com/api/docs/models/${model}`,
      confirmed,
      terms:
        '1 リクエストの全入力（キャッシュを含む）が 272,000 トークンを超えると、そのリクエスト全体で、入力とキャッシュの単価が 2 倍、出力の単価が 1.5 倍になる',
    })),
    {
      provider: 'codex',
      url: 'https://developers.openai.com/api/docs/guides/prompt-caching',
      confirmed,
      terms: 'キャッシュの書き込みは、保持時間が 30 分と 12 時間の 2 種類',
    },
    {
      provider: 'claude',
      url: 'https://platform.claude.com/docs/en/about-claude/pricing',
      confirmed,
      terms:
        '標準 API のテキスト料金。通常の入力、キャッシュの読み取りと書き込み、出力。長文の割増はない。地域料金、優先料金、ツールの加算を含まない',
    },
    {
      provider: 'claude',
      url: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
      confirmed,
      terms: 'キャッシュの書き込みは、保持時間が 5 分と 1 時間の 2 種類',
    },
  ],
};

const longContext: Readonly<LongContext> = { above: 272_000, input_factor: 2, output_factor: 1.5 };

/** The compiler requires every rate, so that no built-in price has a gap. */
function withLongContext(rates: Required<Rates>): ModelPrice {
  return { rates, long_context: { ...longContext } };
}

function flat(rates: Required<Rates>): ModelPrice {
  return { rates };
}

/** US dollars for one million tokens. Each call returns a new list. */
export function standardPrices(): PriceList {
  return {
    codex: {
      'gpt-6.1-sol': withLongContext({
        input: 2,
        cache_read: 0.1,
        cache_write_short: 2.5,
        cache_write_long: 5,
        output: 10,
      }),
      'gpt-6.1-terra': withLongContext({
        input: 1,
        cache_read: 0.05,
        cache_write_short: 1.25,
        cache_write_long: 2.5,
        output: 5,
      }),
      'gpt-6-luna': withLongContext({
        input: 0.1,
        cache_read: 0.01,
        cache_write_short: 0.125,
        cache_write_long: 0.25,
        output: 0.5,
      }),
    },
    claude: {
      'claude-opus-5-6': flat({
        input: 4,
        cache_read: 0.2,
        cache_write_short: 5,
        cache_write_long: 8,
        output: 20,
      }),
      'claude-sonnet-5-6': flat({
        input: 2,
        cache_read: 0.1,
        cache_write_short: 2.5,
        cache_write_long: 4,
        output: 10,
      }),
    },
  };
}
