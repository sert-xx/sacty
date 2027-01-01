import type { Delta } from '@sacty/contracts/worktree';

import { lookup } from '../policy/shape.js';

const testFile = /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/;
const testConfig =
  /^(?:package\.json|pytest\.ini|tox\.ini|pyproject\.toml|(?:vitest|jest|playwright|vite)\.config\.[cm]?[jt]s|\.mocharc\..+|go\.mod)$/;

/** A name is only a hint. Another runner can own a test that one command does not list. */
export function isTestFile(name: string): boolean {
  return testFile.test(name);
}

/** Recognizes the files that can change which tests a command runs. */
export function isTestConfig(name: string): boolean {
  return testConfig.test(name.slice(name.lastIndexOf('/') + 1));
}

/** The positions of the added and edited tests in the paths of a candidate. */
export function testIndices(paths: readonly string[], delta: Delta): number[] {
  return paths.flatMap((name, i) => (isTestFile(name) && (lookup(delta, name) ?? null) !== null ? [i] : []));
}
