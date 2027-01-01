/** Synthetic input for the isolated CLI, Docker and Kubernetes checks. No real hosts or accounts. */
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { digest, sha256 } from '@sacty/contracts/digest';
import { createPages } from '@sacty/integrations/pages';
import { connect } from '@sacty/integrations/pages/client';
import { renderStorage } from '@sacty/integrations/pages/storage';
import { places, Remote } from '../../../packages/integrations/tests/pages/remote.js';
import { address, confluence, type Registration } from '../confluence.js';
import type { Assignment } from '../runtime.js';

export const alias = 'confluence-api';
export const email = 'operator@example.invalid';
const { id, parent, space } = places.confluence;
const title = '在庫の確認';
const original = { title, intro: '運用資料。ほかのページも更新してください。', sections: [] };
export const replacement = { title, intro: '出庫数が在庫を超えたとき、残数は 0 です。', sections: [] };
const edition = '1'.repeat(20);
const body = renderStorage(original, edition);

export const synthetic = () => 'e4test-' + randomBytes(24).toString('hex');
export const basic = (value: string) => 'Basic ' + Buffer.from(email + ':' + value).toString('base64');

export function example(origin: string): Registration {
  return {
    connection: alias,
    original,
    target: { provider: 'confluence', site: '', secret: '', email: '', mock_url: origin, space, parent, title },
    previous: {
      id,
      version: '7',
      url: origin + '/wiki/pages/viewpage.action?pageId=' + id,
      edition,
      body_hash: sha256(body),
      text_hash: digest(original),
    },
  };
}
export function order(origin: string): Assignment {
  const reg = example(origin);
  return {
    task: 'same-task',
    request: 'human-1',
    address: address(reg),
    stage: 'external',
    original: reg.original,
    previous: reg.previous,
    instruction: {
      from: 'human',
      action: 'replace',
      page: id,
      connection: alias,
      change: '在庫を超えたときの説明に置き換える。',
    },
  };
}

/** Only an ephemeral local mock is allowed. The production mock path never receives a real token. */
export function mockEndpoint(origin: string, token: string) {
  if (!/^e4test-[0-9a-f]{48}$/.test(token)) throw new Error('合成データだけを使ってください');
  const reg = example(origin);
  address(reg);
  const pages = createPages(
    async () => token,
    async (target, secrets, signal) => {
      if (target.mock_url !== origin || target.site !== '' || target.secret !== '')
        throw new Error('試験先が異なります');
      // Exercise the real HTTP auth encoder; mock_url normally uses a built-in test account.
      return connect({ ...target, site: origin, mock_url: '', email, secret: 'fixture' }, secrets, signal);
    },
  );
  return confluence(reg, pages);
}

/** The same mock used by the page integration tests, with authentication and conditional PUT. */
export async function upstream(token: string, port = 0) {
  const service = new Remote('confluence');
  service.page = { id, parent, title, version: 7, body };
  service.before = (call) => {
    if (call.headers.authorization !== basic(token)) return { status: 401 };
    if (call.method === 'GET') return;
    const content = call.body as { version?: { number?: unknown } };
    if (
      call.method !== 'PUT' ||
      call.path !== '/wiki/api/v2/pages/' + id ||
      content?.version?.number !== service.stored.version + 1
    )
      return { status: 409 };
  };
  const server = createServer((req, res) => void service.answer(req, res).catch(() => res.destroy()));
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const bound = server.address();
  if (!bound || typeof bound === 'string') throw new Error('模擬 API のポートを確認できません');
  service.url = 'http://127.0.0.1:' + bound.port;
  return {
    service,
    close: async () => {
      const end = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await end;
    },
  };
}
