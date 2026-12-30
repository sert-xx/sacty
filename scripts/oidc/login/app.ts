// Takes the place of Sacty behind the real proxy. The settings and the gate are
// those of Sacty, but there are no tasks and no console. It also refuses the
// cookies that the proxy should have removed. "test.sh control" starts the
// control process instead.
import { createServer } from 'node:http';

import { AccessError, createGate, resolveAuth } from '../../../apps/control/src/identity.js';

const settings = await resolveAuth(process.env, { origin: process.env.SACTY_V2_PUBLIC_ORIGIN });
if (settings.mode !== 'oidc-proxy') throw new Error('SACTY_AUTH_MODE=oidc-proxy が必要です');
const gate = createGate(settings);

const server = createServer((request, response) => {
  try {
    // The login session must end at the proxy.
    if (request.headers.cookie !== undefined) throw new Error('Cookie が Sacty に届きました');
    if (request.url === '/api/me') {
      const creator = gate.authenticate(request);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(creator));
    } else {
      gate.page(request);
      response.end('Sacty');
    }
  } catch (error) {
    // The gate refuses with an AccessError. Anything else is a failure.
    const refused = error instanceof AccessError;
    if (!refused) console.error(error);
    response.statusCode = refused ? error.status : 500;
    response.end();
  }
});
server.listen(8080, '127.0.0.1');
