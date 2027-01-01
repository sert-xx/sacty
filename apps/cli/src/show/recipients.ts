/**
 * Who can receive a new request and its code. The words are those of
 * apps/web/src/lib/recipients.ts.
 */
import type { ProviderName } from '@sacty/contracts/config';
import type { CatalogRecipient } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import { cliNames } from '@sacty/domain/switching';

import { row } from '../extra/output.js';
import { authNames } from './costs.js';

/** Who runs the service behind a login or a key. Nobody can tell here who runs a compatible one. */
const companies: Readonly<Record<ProviderName, string>> = { claude: 'Anthropic', codex: 'OpenAI' };

/** Nothing without a connection, or from an earlier service that does not tell. */
export function recipientLines(recipients: readonly CatalogRecipient[] = []): string[] {
  const [first, ...others] = recipients.map(describe);
  if (first === undefined) return [];
  if (others.length === 0) return [row('AI の送信先', first)];
  return [
    row('AI の送信先', `まず ${first}`),
    `  使えないと分かった工程は、自動で ${others.join('、')}に引き継ぐことがあります。依頼やコードは両方に渡り得ます。`,
  ];
}

function describe({ auth, provider }: CatalogRecipient): string {
  const kind = lookup(authNames, auth) ?? auth;
  const direct = auth === 'subscription' || auth === 'api-key';
  const company = direct ? lookup(companies, provider) : undefined;
  return `${lookup(cliNames, provider) ?? provider}（${company === undefined ? kind : `${company}、${kind}`}）`;
}
