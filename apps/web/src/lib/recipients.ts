// 新しい依頼とコードが、どの AI に渡り得るか。文は、CLI の apps/cli/src/show/recipients.ts とそろえる。
// ここでは知らせるだけで、実際に使えるかと引き継ぐかは、サーバーが工程ごとに判断する。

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

const AUTH: Readonly<Record<CatalogRecipient['auth'], string>> = {
  subscription: '定額契約',
  'api-key': 'API キー',
  bedrock: 'Amazon Bedrock',
  'openai-compatible': '運用者が指定した OpenAI 互換の接続先',
};

/** AI と認証の名前は、費用と規約の表示でも同じものを使う。知らない値はそのまま示す。 */
export const providerName = (provider: string): string => lookup(CLIS, provider) ?? provider;
export const authName = (auth: string): string => lookup(AUTH, auth) ?? auth;

function describe({ auth, provider }: CatalogRecipient): string {
  const kind = authName(auth);
  const direct = auth === 'subscription' || auth === 'api-key';
  const company = direct ? lookup(COMPANIES, provider) : undefined;
  return `${providerName(provider)}（${company ? `${company}、${kind}` : kind}）`;
}

/** 送信先の変更を、1 行で示すための名前。登録がなければ空文字列。 */
export const recipientNames = (recipients: readonly CatalogRecipient[] = []): string =>
  recipients.map(describe).join('、');

/** 接続先の登録がないときと、送信先を返さない前の版のサーバーでは、空文字列。 */
export function recipientNote(recipients: readonly CatalogRecipient[] = []): string {
  const [first, ...others] = recipients.map(describe);
  if (!first) return '';
  if (!others.length) return `AI の送信先は ${first}です。`;
  return `AI の送信先は、まず ${first}です。使えないと分かった工程は、自動で ${others.join('、')}に引き継ぐことがあります。依頼やコードは両方に渡り得ます。`;
}
