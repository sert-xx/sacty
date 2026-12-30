// Logs in through the real proxy and a real provider, as a browser would, and
// checks whom Sacty recognizes. test.sh starts it in their network namespace.
import assert from 'node:assert/strict';
import type { OutgoingHttpHeaders } from 'node:http';

import { askProvider, login, logout, me, origin, sactyPort, send, waitForServices } from './browser.ts';
import type { Browser, Person } from './browser.ts';

async function expectPerson(
  browser: Browser,
  person: Person,
  headers: OutgoingHttpHeaders = {},
): Promise<void> {
  const { status, body } = await browser.send(me, { headers });
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(body), person.creator);
}

/** Someone who is logged in must not become another person. */
async function checkForgery(browser: Browser, self: Person, other: Person): Promise<void> {
  await expectPerson(browser, self, {
    'X-Sacty-Subject': other.subject,
    'X-Sacty-Name': 'forged',
    'X-Sacty-Proxy-Token': 'forged',
    'X-Forwarded-User': other.subject,
  });
  await expectPerson(browser, self, { 'X-Sacty-Subject': [other.subject, other.subject] });
  await expectPerson(browser, self, { Origin: origin });

  const mixed = await browser.send(me, { headers: { Authorization: 'Bearer forged' } });
  assert.equal(mixed.status, 401, '混在した資格情報を受け付けました');
  const foreign = await browser.send(me, { headers: { Origin: 'https://other.example.org' } });
  assert.equal(foreign.status, 403, '別のサイトからの要求を受け付けました');
}

/** The same headers are worth nothing without the proof that the proxy adds. */
async function checkDirectAccess({ subject }: Person): Promise<void> {
  const claimed = { 'X-Sacty-Subject': subject };
  for (const headers of [claimed, { ...claimed, 'X-Sacty-Proxy-Token': 'forged' }]) {
    const { status } = await send(me, { headers, port: sactyPort });
    assert.equal(status, 403, 'プロキシを通らない要求を受け付けました');
  }
}

await waitForServices();

// The provider gives both the same name and address, but different subjects.
const first = await askProvider('first');
const second = await askProvider('second');
assert.notEqual(first.subject, second.subject, '試験用の 2 人を区別できません');

const firstBrowser = await login('first');
const secondBrowser = await login('second');
await expectPerson(firstBrowser, first);
await expectPerson(secondBrowser, second);
await checkForgery(firstBrowser, first, second);
await checkDirectAccess(first);

await logout(firstBrowser);
await expectPerson(secondBrowser, second);
console.log('Login: subject of the provider, two people, forged headers, direct access, sign-out OK');
