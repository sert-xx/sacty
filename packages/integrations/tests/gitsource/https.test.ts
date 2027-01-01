import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { parseGitUrl } from '@sacty/config/git-url';

import type { GitSourceFailure, GitSourceOptions } from '../../src/gitsource.js';
import { connectionFailure, remoteEnvironment } from '../../src/gitsource/client.js';
import { resolveUrl } from '../../src/gitsource/url.js';
import { failsWith, session, setVariable, temporary } from './support.js';

const repository = 'https://git.example.invalid/team/app.git';

interface Contact {
  url: string;
  authorization: string | undefined;
}

/** Answers every request to git.example.invalid with a status, and records what Git sent. */
async function answer(t: TestContext, status: (url: string) => number): Promise<Contact[]> {
  const contacts: Contact[] = [];
  const server = createServer(({ url = '', headers }, response) => {
    contacts.push({ url, authorization: headers.authorization });
    const extra = { Location: '/elsewhere', 'WWW-Authenticate': 'Basic realm="test"' };
    response.writeHead(status(url), extra).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  // Only moves the host to the server of this test, for the URL and for the
  // setting that is bound to it. Whether Git sends a login is left to Git.
  const bin = join(await temporary(t), 'bin');
  await mkdir(bin);
  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
  const script = `#!/bin/sh
test "$GIT_ALLOW_PROTOCOL" = none || export GIT_ALLOW_PROTOCOL=http
case "\${GIT_CONFIG_KEY_0-}" in
http.https://git.example.invalid/*)
  export GIT_CONFIG_KEY_0="http.${local}\${GIT_CONFIG_KEY_0#http.https://git.example.invalid/}" ;;
esac
exec '${real}' -c 'url.${local}.insteadOf=https://git.example.invalid/' "$@"
`;
  await writeFile(join(bin, 'git'), script, { mode: 0o755 });
  setVariable(t, 'PATH', `${bin}:${process.env.PATH ?? ''}`);
  return contacts;
}

test('Git offers a login only to the repository it belongs to', async (t) => {
  const home = await temporary(t);
  const env = remoteEnvironment(parseGitUrl(repository), home, 'user:synthetic');
  // Git itself decides which of its settings apply to a URL.
  const header = (url: string): string => {
    const { stdout, error } = spawnSync('git', ['config', '--get-urlmatch', 'http.extraHeader', url], {
      cwd: home,
      env,
    });
    assert.equal(error, undefined);
    return stdout.toString().trim();
  };
  const expected = `Authorization: Basic ${Buffer.from('user:synthetic').toString('base64')}`;
  assert.equal(header(repository), expected);
  for (const url of [
    'https://other.example.invalid/team/app.git',
    'https://git.example.invalid.other.invalid/team/app.git',
    'https://git.example.invalid:8443/team/app.git',
    'http://git.example.invalid/team/app.git',
    'https://git.example.invalid/team/other.git',
  ]) {
    assert.equal(header(url), '', url);
  }
  assert.equal(env.HOME, home);
  assert.equal(env.GIT_ALLOW_PROTOCOL, 'https');
  assert.equal(env.SSH_AUTH_SOCK, undefined);
});

test('a login is resolved for its own host, and a missing one is not explained', async () => {
  const asked: string[] = [];
  const secrets = (reference: string): Promise<string> => {
    asked.push(reference);
    return Promise.reject(new Error('synthetic'));
  };
  const credentials = { 'git.example.invalid': 'env:FIRST', 'git.example.invalid:8443': 'env:SECOND' };
  await session(
    (sources) =>
      assert.rejects(
        sources.open({ repository }),
        (error) => failsWith('login', repository)(error) && !String(error).includes('synthetic'),
      ),
    { credentials, secrets },
  );
  assert.deepEqual(asked, ['env:FIRST']);
});

test('the answer of a server becomes a reason, and a redirect is not followed', async (t) => {
  let status = 0;
  const requests = await answer(t, () => status);
  const cases: [number, GitSourceFailure][] = [
    [302, 'moved'],
    [401, 'login'],
    [403, 'login'],
    [404, 'missing'],
    [503, 'unreachable'],
  ];
  for (const [next, code] of cases) {
    status = next;
    await session((sources) => assert.rejects(sources.open({ repository }), failsWith(code, repository), code));
  }
  assert.ok(requests.length >= cases.length);
  assert.ok(requests.every(({ url }) => url.startsWith('/team/app.git/')));
});

test('an anonymous repository never gets the login of its host, also after it was used', async (t) => {
  const requests = await answer(t, (url) => (url.startsWith('/team/app.git/') ? 404 : 401));
  const other = 'https://git.example.invalid/team/other.git';
  const asked: string[] = [];
  const options: Partial<GitSourceOptions> = {
    allows: ({ url }) => (url === repository ? 'granted' : 'anonymous'),
    credentials: { 'git.example.invalid': 'env:FIRST' },
    secrets: (reference) => {
      asked.push(reference);
      return Promise.resolve('user:synthetic');
    },
  };
  await session(async (sources) => {
    // The reason names the setting that would permit the login.
    const refused = failsWith('login', 'git_access.repositories');
    await assert.rejects(sources.open({ repository: other }), refused);
    assert.deepEqual(asked, []);
    await assert.rejects(sources.open({ repository }), failsWith('missing', repository));
    await assert.rejects(sources.open({ repository: other }), refused);
  }, options);
  assert.deepEqual(asked, ['env:FIRST']);

  // Without the first group, the second one would prove nothing.
  const sent = (path: string) =>
    requests.filter(({ url }) => url.startsWith(path)).map(({ authorization }) => authorization);
  const login = `Basic ${Buffer.from('user:synthetic').toString('base64')}`;
  assert.deepEqual([...new Set(sent('/team/app.git/'))], [login]);
  assert.ok(sent('/team/other.git/').length >= 2);
  assert.deepEqual([...new Set(sent('/team/other.git/'))], [undefined]);
});

test('a failed connection gets the reason that a person can act on', () => {
  for (const [text, code] of [
    ['sh: 1: ssh: not found', 'git'],
    ['Host key verification failed.\nfatal: Could not read from remote repository.', 'host_key'],
    ['git@example.invalid: Permission denied (publickey).', 'login'],
    ['ERROR: Repository not found.\nfatal: Could not read from remote repository.', 'missing'],
    ['fatal: remote error: upload-pack: not our ref 1111', 'version'],
    ['ssh: Could not resolve hostname git.example.invalid', 'unreachable'],
  ] as const) {
    assert.equal(connectionFailure(text), code, text);
  }
});

test('a relative URL starts at the repository that contains the submodule', () => {
  const https = 'https://git.example.invalid:8443/team/app.git';
  assert.equal(resolveUrl(https, '../rules.git'), 'https://git.example.invalid:8443/team/rules.git');
  assert.equal(resolveUrl(https, '../../rules.git'), 'https://git.example.invalid:8443/rules.git');
  assert.equal(resolveUrl(https, './rules'), `${https}/rules`);
  assert.equal(resolveUrl('git@git.example.invalid:team/app', '../../x/y'), 'git@git.example.invalid:x/y');
  assert.equal(resolveUrl('git@git.example.invalid:/srv/app', '../x'), 'git@git.example.invalid:/srv/x');
  // Neither the host nor the user is part of the path.
  for (const base of [https, 'git@git.example.invalid:team/app']) {
    assert.equal(resolveUrl(base, '../../../x'), undefined, base);
  }
});
