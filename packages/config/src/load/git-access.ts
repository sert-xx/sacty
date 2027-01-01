import { enterpriseHost } from '@sacty/contracts/github';
import { isAbsolute } from 'node:path';

import type {
  AddedChecks,
  GitAccess,
  GitFeatures,
  LocalGuidance,
  TargetFeatures,
} from '@sacty/contracts/config';
import { comparisonCommand, validateChecks } from '@sacty/domain/job';
import { short } from '@sacty/domain/policy';
import { validateInspections } from '@sacty/domain/project';
import { includes } from '@sacty/domain/project/compare';
import { excluded, safePath } from '@sacty/system/worktree';

import { parseGitProposal, parseGitScope, parseGitUrl } from '../git-url.js';
import { validRef } from '../secrets.js';
import { each } from './decode.js';
import { checkRevision, resolvePath } from './location.js';
import { validatePageTarget } from './page.js';

/**
 * Checks what registered projects may use from Git and from this host. Hosts and
 * URLs are kept in the form that their parser returns, so that both sides of a
 * later comparison are written alike. It opens nothing, neither here nor there.
 */
export function resolveGitAccess(access: Readonly<GitAccess>, baseDir: string): GitAccess {
  const {
    added_checks: added,
    checkouts,
    credentials,
    directories,
    guidance,
    proposals,
    repositories,
  } = access;
  const resolved: GitAccess = {};
  if (access.github_hosts) {
    const names = access.github_hosts.map((host) => host.toLowerCase());
    if (!names.every(enterpriseHost) || new Set(names).size !== names.length) {
      throw new Error(
        'git_access.github_hosts に GitHub Enterprise Server のホスト名を重複なく指定してください',
      );
    }
    resolved.github_hosts = names;
  }
  if (repositories !== undefined) {
    // An empty list could mean everything or nothing, so it must be explicit.
    if (repositories.length === 0) {
      throw new Error(
        'git_access.repositories が空です。使用を許可する Git の URL を、登録した URL も含めて指定してください。項目ごと省くと、手元で使う場合は登録した Git と、同じホストで認証なしに読める規約だけを使えます。共有 DB を使う場合はどの Git も使えません',
      );
    }
    numbered('repositories', repositories, parseGitScope);
    resolved.repositories = [...repositories];
  }
  if (proposals !== undefined) {
    const permitted = numbered('proposals', proposals, parseGitProposal);
    // With a second spelling, removing one entry would not withdraw the permission.
    requireUnique(
      'proposals',
      permitted.map(({ key }) => key),
    );
    resolved.proposals = permitted.map(({ url }) => url);
  }
  if (directories !== undefined) {
    resolved.directories = numbered('directories', directories, (path) => localPath(path, baseDir));
  }
  if (credentials !== undefined) {
    const hosts = numbered('credentials', Object.entries(credentials), ([host, ref]) => ({
      host: parseHost(host),
      ref: checkRef(ref),
    }));
    requireUnique(
      'credentials',
      hosts.map(({ host }) => host),
    );
    resolved.credentials = Object.fromEntries(hosts.map(({ host, ref }) => [host, ref]));
  }
  if (checkouts !== undefined) {
    const copies = numbered('checkouts', Object.entries(checkouts), ([url, path]) => ({
      repository: parseGitUrl(url),
      path: localPath(path, baseDir),
    }));
    // Two spellings of one repository would leave open which copy is used.
    requireUnique(
      'checkouts',
      copies.map(({ repository }) => repository.key),
    );
    resolved.checkouts = Object.fromEntries(copies.map(({ repository, path }) => [repository.url, path]));
  }
  if (guidance !== undefined) {
    resolved.guidance = each('git_access.guidance', guidance, (place) => resolveGuidance(place, baseDir));
  }
  if (access.features !== undefined) {
    resolved.features = each('git_access.features', access.features, resolveFeatures);
  }
  if (added !== undefined) {
    resolved.added_checks = Object.fromEntries(
      Object.entries(added).map(([project, targets]) => [
        project,
        each(`git_access.added_checks.${project}`, targets, resolveAddedChecks),
      ]),
    );
  }
  return resolved;
}

/**
 * Only checks the form. Whether the URLs are those of a task, and how many checks
 * it may have together with its own ones, is decided when it is checked again.
 */
function resolveAddedChecks({ checks, repository, url }: AddedChecks): AddedChecks {
  const urls = { url: readUrl('url', url), repository: readUrl('repository', repository) };
  validateChecks(checks);
  if (checks.some((command, index) => includes(checks.slice(0, index), command))) {
    throw new Error('checks に同じ検証が複数あります。1件にまとめてください');
  }
  return { ...urls, checks };
}

function resolveFeatures(features: GitFeatures): GitFeatures {
  const { pages, profiles } = features;
  if (pages) each('pages', pages, validatePageTarget);
  return {
    ...features,
    url: readUrl('url', features.url),
    ...(profiles && { profiles: each('profiles', profiles, resolveProfile) }),
  };
}

function resolveProfile(profile: TargetFeatures): TargetFeatures {
  const { comparison, inspections = [] } = profile;
  if (comparison && (!comparisonCommand(comparison.command) || !short(comparison.input, 1600))) {
    throw new Error('comparison には固定した実行コマンドと入力の説明が必要です');
  }
  if (!comparison && !inspections.length) throw new Error('点検または操作比較を登録してください');
  if (inspections.length) {
    const checks = inspections.map((item) => item.command);
    validateChecks(checks);
    validateInspections({
      checks,
      inspections: inspections.map(({ command, ...details }) => ({
        ...details,
        check: checks.findIndex((item) => includes([item], command)) + 1,
      })),
    });
  }
  return { ...profile, repository: readUrl('repository', profile.repository) };
}

function readUrl(field: string, text: string): string {
  try {
    return parseGitUrl(text).url;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'URL が不正です';
    throw new Error(`${field}: ${reason}`, { cause: error });
  }
}

/**
 * Only checks the form. Whether the directories cover the place is decided when
 * it is read, so that one project without its guidance never stops the others.
 */
function resolveGuidance({ path, ref, repo }: LocalGuidance, baseDir: string): LocalGuidance {
  if (!isAbsolute(repo) && !repo.startsWith('~/')) {
    throw new Error(
      'repo には制御側にあるフォルダーを、絶対パスか ~/ で始まるパスで指定してください。URL と相対パスは使えません',
    );
  }
  if (ref !== undefined) checkRevision(ref, 'ref', 'ブランチ名またはタグ名');
  if (path !== undefined && path !== '.' && !safePath(path)) {
    throw new Error('path には repo の中の相対パスを指定してください。全体は . で表します');
  }
  return {
    repo: localPath(repo, baseDir),
    ...(ref !== undefined && { ref }),
    ...(path !== undefined && { path }),
  };
}

/** Names an entry by its position, because its text can hold a token. */
function numbered<T, Result>(field: string, items: readonly T[], step: (item: T) => Result): Result[] {
  return items.map((item, index) => {
    try {
      return step(item);
    } catch (error) {
      const reason = error instanceof Error ? error.message : '設定が不正です';
      throw new Error(`git_access.${field} の ${index + 1} 件目: ${reason}`, { cause: error });
    }
  });
}

function requireUnique(field: string, keys: readonly string[]): void {
  if (new Set(keys).size === keys.length) return;
  throw new Error(`git_access.${field} に同じ対象が複数あります。表記の違いも確認し、1件にまとめてください`);
}

/** Uses the rules for a URL, so that a registered host is written like the one it is compared with. */
function parseHost(host: string): string {
  if (host.includes('/')) {
    throw new Error('github.com のように、ホスト名と必要なポートだけを指定してください');
  }
  return parseGitUrl(`https://${host}/owner/name`).host;
}

function checkRef(ref: string): string {
  if (validRef(ref)) return ref;
  throw new Error(
    'キーチェーン項目名、op:// 参照または env:変数名を指定してください。認証情報そのものは書けません',
  );
}

function localPath(path: string, baseDir: string): string {
  const resolved = path === '' ? '' : resolvePath(baseDir, path);
  if (resolved === '' || excluded(resolved)) {
    throw new Error('フォルダーの場所を指定してください。鍵や認証情報を置くフォルダーは使えません');
  }
  return resolved;
}
