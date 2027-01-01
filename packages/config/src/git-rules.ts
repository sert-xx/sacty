import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import type { GitAccess } from '@sacty/contracts/config';
import type { GitRules } from '@sacty/domain/project';
import { sameRepository } from '@sacty/contracts/git-url';
import { within } from '@sacty/system/worktree/paths';

import { configuredGithub } from '@sacty/contracts/github';
import { onGitHub, parseGitUrl } from './git-url.js';
import type { GitUrl } from './git-url.js';
import { sameTarget } from './load/location.js';
import { findCheckouts, repositoryPermission } from './permit.js';

/**
 * The rules for confirming later what was permitted before a connection. Both
 * use the same decision. Pass `shared` as false only if it is certain that a
 * single person uses this installation.
 */
export function createGitRules(access: GitAccess | undefined, shared: boolean): GitRules {
  return {
    sameRepository,

    onGitHub(repository) {
      const url = read(repository);
      return url && (onGitHub(url) ?? configuredGithub(repository, access?.github_hosts));
    },

    permission(repository, registered = '') {
      if (keyOf(repository) === undefined) return 'denied';
      // Nothing follows from a registration that does not exist.
      const listed = shared || keyOf(registered) === undefined;
      return repositoryPermission(repository, { access, registered, shared: listed });
    },

    permitsDirectory(path) {
      if (!isAbsolute(path)) return false;
      return (access?.directories ?? []).some((root) => within(path, root) || within(path, realPath(root)));
    },

    assignsCheckout(repository, path) {
      if (keyOf(repository) === undefined) return false;
      const assigned = findCheckouts(repository, access);
      // A link or another spelling can name the same directory. If it is gone, only the same path counts.
      return assigned.length === 1 && sameTarget({ path: assigned[0] }, { path });
    },
  };
}

/** Undefined for a text that is no usable URL. It never names the same repository as another one. */
function keyOf(url: string): string | undefined {
  return read(url)?.key;
}

function read(url: string): GitUrl | undefined {
  try {
    return parseGitUrl(url);
  } catch {
    return undefined;
  }
}

/** What was read is recorded without links, unlike the path in the settings. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // The content is fixed already, so the directory itself may be gone.
    return path;
  }
}
