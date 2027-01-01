// 新しい依頼とコードが、どの AI に渡り得るか。日本語の文は、CLI の apps/cli/src/show/recipients.ts とそろえる。
// ここでは知らせるだけで、実際に使えるかと引き継ぐかは、サーバーが工程ごとに判断する。

import { read, say, text, type Text } from './locale';
import { lookup } from './lookup';
import type { CatalogRecipient } from './types';

const CLIS: Readonly<Record<CatalogRecipient['provider'], string>> = {
  codex: 'Codex',
  claude: 'Claude Code',
};

/** ログインか鍵で直接つなぐときの提供元。互換の接続先の運営者はここでは分からないので、提供元の名前を付けない。 */
const COMPANIES: Readonly<Record<CatalogRecipient['provider'], string>> = {
  codex: 'OpenAI',
  claude: 'Anthropic',
};

const AUTH: Readonly<Record<CatalogRecipient['auth'], Text | string>> = {
  subscription: text('定額契約', 'subscription'),
  'api-key': text('API キー', 'API key'),
  runtime: text('実行環境で設定された接続先', 'endpoint set by the runtime'),
  bedrock: 'Amazon Bedrock',
  'openai-compatible': text(
    '運用者が指定した OpenAI 互換の接続先',
    'OpenAI-compatible endpoint set by the operator',
  ),
};

/** AI と認証の名前は、費用と規約の表示でも同じものを使う。知らない値はそのまま示す。 */
export const providerName = (provider: string): string => lookup(CLIS, provider) ?? provider;
export const authName = (auth: string): string => read(lookup(AUTH, auth) ?? auth);

function describe({ auth, provider }: CatalogRecipient): string {
  const kind = authName(auth);
  const direct = auth === 'subscription' || auth === 'api-key';
  const company = direct ? lookup(COMPANIES, provider) : undefined;
  const name = providerName(provider);
  return say(
    `${name}（${company ? `${company}、${kind}` : kind}）`,
    `${name} (${company ? `${company}, ${kind}` : kind})`,
  );
}

const joined = (names: readonly string[]): string => names.join(say('、', ', '));

/** 送信先の変更を、1 行で示すための名前。登録がなければ空文字列。 */
export const recipientNames = (recipients: readonly CatalogRecipient[] = []): string =>
  joined(recipients.map(describe));

/** 接続先の登録がないときと、送信先を返さない前の版のサーバーでは、空文字列。 */
export function recipientNote(recipients: readonly CatalogRecipient[] = []): string {
  const [first, ...others] = recipients.map(describe);
  if (!first) return '';
  if (!others.length) return say(`AI の送信先は ${first}です。`, `AI requests go to ${first}.`);
  const next = joined(others);
  return say(
    `AI の送信先は、まず ${first}です。使えないと分かった工程は、自動で ${next}に引き継ぐことがあります。依頼やコードは両方に渡り得ます。`,
    `AI requests go to ${first} first. Steps that cannot use it may be handed over automatically to ${next}. Your task and code may be sent to ${others.length > 1 ? 'all of them' : 'both'}.`,
  );
}
