import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { Images } from '@sacty/application/ports';

/** Answers for the local Docker, which these tests do not need. */
export const images: Images = {
  resolve: async (_backend, { image }) => ({ reference: image, id: `sha256:${'a'.repeat(64)}` }),
};

export const settings = `version: 1
defaults:
  backend: local
projects:
  shop:
    path: ./shop
    checks: [[node, --test]]
providers:
  codex:
    auth: {mode: subscription}
backends:
  local: {kind: docker, image: worker:test}
`;

export async function tempDir(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sacty-start-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export function git(dir: string, ...args: readonly string[]): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
  return execFileSync('git', [...identity, '-c', 'commit.gpgSign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      LC_ALL: 'C',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
