import assert from 'node:assert/strict';
import { test } from 'node:test';

import { onGitHub, parseGitScope, parseGitUrl } from '../src/git-url.js';

function rejects(text: string, expected: RegExp): void {
  assert.throws(() => parseGitUrl(text), expected, text);
}

test('the accepted forms give Git a stable value', () => {
  assert.deepEqual(parseGitUrl('https://GitHub.com:443/Example/Project.git/'), {
    url: 'https://github.com/Example/Project.git',
    transport: 'https',
    host: 'github.com',
    github: 'Example/Project',
    key: 'github.com/example/project',
  });
  assert.deepEqual(parseGitUrl('ssh://git@git.example.org:2222/team/app.git'), {
    url: 'ssh://git@git.example.org:2222/team/app.git',
    transport: 'ssh',
    host: 'git.example.org:2222',
    key: 'ssh://git@git.example.org:2222/team/app',
  });
  assert.deepEqual(parseGitUrl('git@git.example.org:team/app.git'), {
    url: 'git@git.example.org:team/app.git',
    transport: 'ssh',
    host: 'git.example.org',
    key: 'git@git.example.org:team/app',
  });
  for (const text of [
    'https://git.example.org:8443/group/sub/app',
    'https://git.example.org/team/my%20app/_git/app',
    'ssh://git.example.org:22/~user/app.git/',
    'git@git.example.org:/srv/git/app.git',
    'git@github.com:example/project.git',
  ]) {
    const first = parseGitUrl(text);
    assert.deepEqual(parseGitUrl(first.url), first, text);
  }
});

test('a key joins the spellings of one repository and nothing else', () => {
  const key = (text: string): string => parseGitUrl(text).key;
  for (const text of [
    'https://github.com/Example/Project',
    'ssh://git@github.com/example/project.git',
    'git@github.com:example/project.git',
  ]) {
    assert.equal(key(text), 'github.com/example/project', text);
  }
  assert.equal(key('https://git.example.org/team/%61pp.git'), key('https://git.example.org/team/app'));
  assert.equal(key('git@git.example.org:/srv/app'), key('ssh://git@git.example.org/srv/app.git'));

  const app = 'https://git.example.org/team/app';
  for (const [a, b] of [
    // Only GitHub is known to ignore the letter case.
    [app, 'https://git.example.org/team/App'],
    [app, 'https://git.example.org:8443/team/app'],
    [app, 'ssh://git.example.org/team/app'],
    ['ssh://git@git.example.org/team/app', 'ssh://other@git.example.org/team/app'],
    // One path starts at the home directory, the other at the root.
    ['git@git.example.org:team/app', 'git@git.example.org:/team/app'],
  ] as const) {
    assert.notEqual(key(a), key(b), b);
  }
});

test('the second host of GitHub for SSH leads to the same repository, but keeps its own key', () => {
  const name = (text: string): string | undefined => onGitHub(parseGitUrl(text));
  for (const text of [
    'https://github.com/Example/Project.git',
    'git@github.com:Example/Project',
    'ssh://git@ssh.github.com:443/Example/Project.git',
    'ssh://ssh.github.com:443/Example/Project',
    'git@SSH.github.com:Example/Project.git',
    'git@ssh.github.com:/Example/Project',
  ]) {
    assert.equal(name(text), 'Example/Project', text);
  }
  const second = parseGitUrl('ssh://git@ssh.github.com:443/example/project.git');
  assert.equal(second.github, undefined);
  assert.equal(second.key, 'ssh://git@ssh.github.com:443/example/project');

  for (const text of [
    'https://git.example.org/example/project',
    'https://ssh.github.com/example/project',
    'ssh://git@ssh.github.com.example.org:443/example/project',
    'ssh://git@other-ssh.github.com:443/example/project',
    'ssh://git@ssh.github.com:443/project',
    'ssh://git@ssh.github.com:443/example/project/part',
  ]) {
    assert.equal(name(text), undefined, text);
  }
});

test('an entry of the operator covers one repository or a folder', () => {
  const covers = (entry: string, text: string): boolean => parseGitScope(entry)(parseGitUrl(text));
  for (const [entry, inside, outside] of [
    [
      'https://github.com/example/project.git',
      'git@github.com:Example/project',
      'https://github.com/example/project-2',
    ],
    ['https://github.com/example/', 'https://github.com/example/any', 'https://github.com/example-2/any'],
    [
      'https://git.example.org/team/',
      'https://git.example.org/team/sub/app',
      'https://git.example.org/team-2/app',
    ],
    ['https://git.example.org/', 'https://git.example.org/app', 'https://git.example.org.example.net/app'],
    ['git@git.example.org:team/', 'git@git.example.org:team/app', 'other@git.example.org:team/app'],
  ] as const) {
    assert.equal(covers(entry, inside), true, inside);
    assert.equal(covers(entry, outside), false, outside);
  }
  for (const entry of ['', '/', 'https://', 'https:///', 'https://github.com/example/project/', '/srv/git/']) {
    assert.throws(() => parseGitScope(entry), /Git の URL|GitHub の URL/, entry);
  }
});

test('forms that reach this host, run a helper or lack encryption are rejected', () => {
  rejects('http://git.example.org/team/app', /http:\/\/ は使えません/);
  for (const text of [
    '',
    '/srv/git/app',
    '~/app',
    './app',
    '../app',
    'file:///srv/git/app',
    'ext::sh -c true'.replaceAll(' ', '%20'),
    'git://git.example.org/team/app',
    'git+ssh://git.example.org/team/app',
    'HTTPS://git.example.org/team/app',
    'github.com/example/project',
    'git.example.org:team/app',
    '--upload-pack=tool',
  ]) {
    rejects(text, /のいずれかの形/);
  }
});

test('nothing can be taken for an option, another host or another folder', () => {
  for (const text of [
    'ssh://-oProxyCommand=tool/app',
    'ssh://git@-option/app',
    'git@-option:team/app',
    'https:///team/app',
    'https://git_host/team/app',
    'https://git.example.org./team/app',
    'https://git.example.org:0/team/app',
    'https://git.example.org:65536/team/app',
    'https://git.example.org:/team/app',
    'https://[::1]/team/app',
    'https://git.example.org\\team/app',
    'ssh://git@git.example.org:team/app',
  ]) {
    rejects(text, /ホスト名とポート/);
  }
  for (const text of [
    'https://git.example.org',
    'https://git.example.org/',
    'https://git.example.org/team//app',
    'https://git.example.org/team/../app',
    'https://git.example.org/team/%2e%2e/app',
    'https://git.example.org/team%2Fapp',
    'https://git.example.org/team/%0Aapp',
    'https://git.example.org/team/%E2%80%AEapp',
    'https://git.example.org/team/%ff',
    'https://git.example.org/team/%zz',
    'https://git.example.org/team/.git',
    'https://git.example.org/team/app#main',
    'https://git.example.org/team/app?ref=main',
    'https://git.example.org/team/app\\other',
    'git@git.example.org:',
    'git@git.example.org:-option',
    'git@git.example.org::team/app',
    'git@git.example.org:team/%61pp',
  ]) {
    rejects(text, /パスを確認/);
  }
  for (const text of [
    'https://git.example.org/team/my app',
    'https://git.example.org/team/app\n',
    'https：//git.example.org/team/app',
    `https://git.example.org/${'a'.repeat(2048)}`,
  ]) {
    rejects(text, /空白と全角文字/);
  }
});

test('a page of GitHub is not a repository', () => {
  for (const path of ['example', 'example/project/tree/main', 'example/project/issues/1']) {
    rejects(`https://github.com/${path}`, /所有者\/リポジトリ/);
  }
});

test('credentials are rejected and never repeated', () => {
  for (const text of [
    'https://synthetic@github.com/example/project',
    'https://user:synthetic@github.com/example/project',
    'https://synthetic@evil@github.com/example/project',
    'ssh://git:synthetic@github.com/example/project',
    'git:synthetic@github.com:example/project',
    'https://github.com/example/project?token=synthetic',
    'http://user:synthetic@github.com/example/project',
    `ssh://${'synthetic'.repeat(5)}@github.com/example/project`,
  ]) {
    assert.throws(
      () => parseGitUrl(text),
      (error) => error instanceof Error && !`${error.stack} ${String(error.cause)}`.includes('synthetic'),
      text,
    );
  }
  rejects('https://user@git.example.org/team/app', /認証情報は書けません/);
});
