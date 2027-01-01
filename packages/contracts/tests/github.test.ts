import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredGithub, enterpriseHost, githubLink, githubSite, validGithubId } from '../src/github.js';

test('GitHub.com keeps the legacy identity; a different Git host only becomes GHES by opt-in', () => {
  const url = 'https://code.example.org/Team/Repo.git';
  assert.equal(configuredGithub(url), undefined);
  const id = configuredGithub(url, ['code.example.org']);
  assert.equal(id, 'code.example.org/Team/Repo');
  assert.deepEqual(githubSite(id), {
    host: 'code.example.org',
    name: 'Team/Repo',
    url: 'https://code.example.org/Team/Repo',
  });
  assert.equal(githubSite('Team/Repo').host, 'github.com');
  assert.equal(configuredGithub('git@github.com:Team/Repo.git'), 'Team/Repo');
  assert.equal(validGithubId(id, []), false);
  assert.deepEqual(githubLink('https://code.example.org/Team/Repo/pull/4', 'pull'), { github: id, number: 4 });
  assert.deepEqual(githubLink('https://github.com/Team/Repo/pull/4', 'pull'), {
    github: 'Team/Repo',
    number: 4,
  });
});
test('no ambiguous host can receive a credential', () => {
  for (const host of [
    'x',
    'github.com',
    'github.com.example',
    'ssh.github.com',
    'github.localhost',
    'a.ghe.com',
    '3.4.5.6',
    'host.example:443',
    'a..b',
    'a-.b',
    'x@a.b',
    'a.b?x',
    'a.b#x',
    'a.b/path',
    'a.b\\t',
    'a.b\n',
  ]) {
    assert.equal(enterpriseHost(host), false, host);
    assert.equal(validGithubId(host + '/x/y'), false, host);
  }
  for (const path of ['pull/1#c', 'pull/1/', 'pull/01', 'pull/1?token=x', 'pull/0', 'issues/1']) {
    assert.equal(githubLink('https://code.example.org/team/repo/' + path, 'pull'), undefined);
  }
});
