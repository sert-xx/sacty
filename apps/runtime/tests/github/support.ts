import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { type Publication, PublicationError, type PublicationRejection } from '@sacty/contracts/backend';
import { createFile, diffFor } from '@sacty/system/worktree';

const systemPath = process.env.PATH ?? '';
const systemGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

export const github = 'test/example';
export const token = 'synthetic-token';
export const head = 'feat/issue-1-sacty-aaaaaaaaaaaaaaaa';
const creation = `api --hostname github.com repos/${github}/pulls `;

/** The published draft as gh describes it. `@head` stands for the commit of its branch. */
export const pull = {
  number: 7,
  state: 'OPEN',
  isDraft: true,
  baseRefName: 'main',
  headRefName: head,
  headRefOid: '@head',
  isCrossRepository: false,
};

export type Row = readonly [mode: '100644' | '100755', path: string, content: string];

export interface Fixture {
  /** Takes the place of the repository on GitHub. */
  remote: string;
  /** The parent of every temporary directory that the tested code creates. */
  temporary: string;
  /**
   * The files that control the substitute commands. `lose-push` and
   * `lose-create` fail after the write. `deny-push` and `refuse-create` hold the
   * output of a failure that has written nothing. `race` is a script that runs
   * right before a push. `pull` describes the draft. Each line of `lag` is the
   * commit that one look at the draft shows instead of the present one.
   */
  state: string;
  /** The commands that ran, one per line. Making a publication runs some as well. */
  calls(): Promise<string[]>;
  /** What the tested code did not clean up. Tools may keep their own caches there. */
  leftovers(): Promise<string[]>;
}

export function git(dir: string, args: readonly string[], input = ''): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
  const env = { PATH: systemPath, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' };
  const options = { cwd: dir, input, env, encoding: 'utf8', stdio: 'pipe' } as const;
  return execFileSync(systemGit, [...identity, ...args], options).trim();
}

/** Moves a branch of the bare repository to a new commit with exactly these files. */
export function commit(dir: string, branch: string, rows: readonly Row[], parent?: string): string {
  const index = rows.map(([mode, path, content]) => {
    return `${mode} ${git(dir, ['hash-object', '-w', '--stdin'], content)}\t${path}\0`;
  });
  git(dir, ['read-tree', '--empty']);
  git(dir, ['update-index', '-z', '--index-info'], index.join(''));
  const parents = parent === undefined ? [] : ['-p', parent];
  const id = git(dir, ['commit-tree', ...parents, '-m', 'fixture', git(dir, ['write-tree'])]);
  git(dir, ['update-ref', `refs/heads/${branch}`, id]);
  return id;
}

export function branches(dir: string): string[] {
  return git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
    .split('\n')
    .filter((name) => name !== '');
}

// The real Git runs against a local repository. Only the address is replaced.
function gitScript(root: string, state: string): string {
  return `#!/bin/sh
printf 'git %s\\n' "$*" >>'${state}/calls'
if test -e '${state}/deny-push'; then case "$*" in *' push '*) cat '${state}/deny-push' >&2; exit 128 ;; esac; fi
if test -e '${state}/race'; then case "$*" in *' push '*) sh '${state}/race' ;; esac; fi
'${systemGit}' -c 'url.file://${root}/.insteadOf=https://github.com/' -c 'url.file://${root}/.insteadOf=https://code.example.org/' -c protocol.file.allow=always "$@"
status=$?
if test -e '${state}/lose-push'; then case "$*" in *' push '*) exit 1 ;; esac; fi
exit $status
`;
}

function ghScript(remote: string, state: string): string {
  return `#!/bin/sh
cd '${state}' || exit 1
printf 'gh %s\\n' "$*" >>calls
printf '%s|%s' "$GH_TOKEN" "$GH_CONFIG_DIR" >login
case "$*" in
  'api --hostname code.example.org '*)
    test "$GH_ENTERPRISE_TOKEN" = 'synthetic-token' && test -z "$GH_TOKEN" || exit 1
    case "$4" in
      repos/test/example) if test "$5" = '--jq'; then cat name; else cat server; fi ;;
      repos/test/example/pulls/13) cat existing ;;
      graphql) cat > mutation; cat answer; test ! -e refuse ;;
      *) exit 1 ;;
    esac ;;
  'pr list '*) cat pulls ;;
  'pr view ${pull.number} --repo ${github} '*)
    shown=$(head -n 1 lag)
    tail -n +2 lag >rest
    mv rest lag
    test -n "$shown" || shown=$('${systemGit}' -C '${remote}' rev-parse --verify --quiet 'refs/heads/${head}')
    sed "s/@head/$shown/" pull ;;
  '${creation}'*)
    cat >request
    if test -e refuse-create; then cat refuse-create; exit 1; fi
    cp created pulls
    if test -e lose-create; then cat lose-create; exit 1; fi ;;
  'api --hostname github.com repos/${github} '*) cat name ;;
  *) exit 1 ;;
esac
`;
}

/** Checks what a failure states. Without a code, it must leave the outcome open. */
export function proves(code?: PublicationRejection): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof Error);
    return code === (error instanceof PublicationError ? error.code : undefined);
  };
}

/** The requests for a draft among the commands that ran. */
export function creations(calls: readonly string[]): string[] {
  return calls.filter((call) => call.startsWith(`gh ${creation}`));
}

/** Puts substitutes for git and gh first in PATH. Neither can reach a network. */
export async function fixture(t: TestContext): Promise<Fixture> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sacty-github-')));
  const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  t.after(async () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  const bin = join(root, 'bin');
  const state = join(root, 'state');
  const temporary = join(root, 'temporary');
  const remotes = join(root, 'remotes');
  const remote = join(remotes, `${github}.git`);
  for (const dir of [bin, state, temporary, remote]) await mkdir(dir, { recursive: true });

  git(remote, ['init', '-q', '--bare', '--template=', '--initial-branch=main']);
  git(remote, ['config', 'uploadpack.allowFilter', 'true']);
  git(remote, ['config', 'receive.autogc', 'false']);
  await writeFile(join(bin, 'git'), gitScript(remotes, state), { mode: 0o755 });
  await writeFile(join(bin, 'gh'), ghScript(remote, state), { mode: 0o755 });
  await writeFile(join(state, 'calls'), '');
  await writeFile(join(state, 'name'), `${github}\n`);
  await writeFile(join(state, 'pulls'), '[]');
  await writeFile(join(state, 'pull'), JSON.stringify(pull));
  await writeFile(join(state, 'lag'), '');
  await writeFile(join(state, 'created'), JSON.stringify([{ headRefName: head, isCrossRepository: false }]));

  process.env.PATH = `${bin}:${systemPath}`;
  process.env.TMPDIR = temporary;
  const calls = async (): Promise<string[]> =>
    (await readFile(join(state, 'calls'), 'utf8')).split('\n').filter((line) => line !== '');
  const leftovers = async (): Promise<string[]> =>
    (await readdir(temporary)).filter((name) => name.startsWith('sacty-'));
  return { remote, temporary, state, calls, leftovers };
}

/** An approved change of src/a, made by the code that produces the real patches. */
export async function publication(base: string, content = 'two\n'): Promise<Publication> {
  const file = (value: string) => createFile(Buffer.from(value));
  const { patch } = await diffFor(
    { 'src/a': file('one\n') },
    { 'src/a': file(content), 'src/new file': file('new\n') },
  );
  return {
    id: 'a'.repeat(32),
    github,
    branch: 'main',
    base,
    issue: 1,
    title: 'fix: 合成の変更',
    message: `fix: 合成の変更\n\nSacty-Task: ${'a'.repeat(32)}`,
    patch,
    body: '確認済みの本文\n',
  };
}
