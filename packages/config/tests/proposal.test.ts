import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { GitAccess } from '@sacty/contracts/config';
import { definitionFiles, type ProposalPermission } from '@sacty/contracts/project';

import { contextFile } from '../src/context.js';
import { checkGitAccess, permitProposal } from '../src/permit.js';
import { parse, rejects, sample } from './load/support.js';

const registered = 'https://github.com/example/project-context.git';
const other = 'https://github.com/example/other-context.git';
const hosted = 'https://git.example.org/team/context.git';
const everything = ['https://github.com/example/', 'https://git.example.org/team/'];

const permit = (access: GitAccess | undefined, url = registered, shared = false): ProposalPermission =>
  permitProposal({ access, registered: url, shared });

const written = (...lines: readonly string[]): string =>
  `${sample}git_access:\n${lines.map((line) => `  ${line}\n`).join('')}`;

test('a permission to read never includes one to propose', () => {
  const readable: (GitAccess | undefined)[] = [
    undefined,
    {},
    { repositories: everything },
    { repositories: [registered], proposals: [] },
  ];
  for (const access of readable) {
    const { fault } = permit(access);
    assert.equal(fault?.code, 'forbidden');
    assert.match(fault.message, /運用者が.*git_access\.proposals/);
  }
  const access = { repositories: everything, proposals: [registered] };
  assert.deepEqual(permit(access), { github: 'example/project-context' });
  assert.deepEqual(permit(access, registered, true), { github: 'example/project-context' });
});

test('a permission to propose never includes one to read', () => {
  for (const access of [{ proposals: [registered], repositories: [other] }, { proposals: [registered] }]) {
    const { fault } = permit(access, registered, true);
    assert.equal(fault?.code, 'forbidden');
    assert.match(fault.message, /git_access\.repositories/);
  }
  // Without a list, a single person may read what they have registered.
  assert.deepEqual(permit({ proposals: [registered] }), { github: 'example/project-context' });
});

test('one entry is enough for every name and spelling of a repository, and for no other one', () => {
  const access = { repositories: everything, proposals: ['git@github.com:Example/project-context'] };
  for (const url of [
    registered,
    'https://github.com/Example/project-context',
    'git@github.com:example/project-context.git',
  ]) {
    assert.equal(permit(access, url).fault, undefined, url);
  }
  // The name of a registration is not part of the question, so it cannot take the permission along.
  for (const url of [
    other,
    'https://github.com/example/project-context-2',
    'https://github.com/example-2/project-context',
  ]) {
    const { fault } = permit({ ...access, repositories: [...everything, url] }, url);
    assert.match(fault?.message ?? '', /git_access\.proposals/, url);
  }
});

test('a pull request needs a repository on GitHub, whatever is permitted', () => {
  const { fault } = permit({ repositories: everything, proposals: [hosted] }, hosted);
  assert.match(fault?.message ?? '', /github\.com にない.*差分/);
  assert.doesNotMatch(fault?.message ?? '', /git_access/);
});

test('a permission for GitHub does not reach a registration through its second host for SSH', () => {
  const second = 'ssh://git@ssh.github.com:443/example/project-context.git';
  for (const proposals of [[registered], [second], [registered, second]]) {
    const { fault, github } = permit({ repositories: [...everything, second], proposals }, second);
    assert.deepEqual([fault?.code, github], ['forbidden', undefined]);
  }
  assert.equal(permit({ repositories: everything, proposals: [second] }).fault?.code, 'forbidden');
});

test('the settings keep one exact URL for each repository', () => {
  const text = written('proposals: ["https://GitHub.com:443/example/project-context.git"]');
  assert.deepEqual(parse(text).git_access, { proposals: [registered] });
  assert.deepEqual(parse(written('proposals: []', 'directories: []')).git_access, {
    proposals: [],
    directories: [],
  });

  const cases: [entries: string, expected: RegExp][] = [
    [`["${registered}", stock]`, /proposals の 2 件目.*Git の URL/],
    ['["https://github.com/example/"]', /proposals の 1 件目.*1件ずつ/],
    ['["https://git.example.org/team/"]', /proposals の 1 件目.*1件ずつ/],
    ['["https://github.com/example"]', /proposals の 1 件目/],
    ['["https://github.com/example/*"]', /proposals の 1 件目/],
    [`["${registered}", "git@github.com:Example/project-context"]`, /proposals に同じ対象が複数/],
    [`{stock: "${registered}"}`, /git_access\.proposals には一覧/],
  ];
  for (const [entries, expected] of cases) rejects(written(`proposals: ${entries}`), expected);
});

test('an error in the list is reported without what could be a token', () => {
  const proposals = [registered, 'https://synthetic@github.com/example/context'];
  const hidden = (error: unknown): boolean =>
    error instanceof Error &&
    error.message.includes('git_access.proposals の') &&
    !`${error.stack} ${String(error.cause)}`.includes('synthetic');
  assert.throws(() => checkGitAccess({ proposals }), hidden);
  assert.throws(() => permit({ proposals }), hidden);
  assert.throws(() => parse(written(`proposals: ${JSON.stringify(proposals)}`)), hidden);
});

test('an edit of the guidance cannot name a file of the definition', () => {
  for (const name of Object.values(definitionFiles)) assert.equal(contextFile(name), false, name);
});
