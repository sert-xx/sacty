import { isUtf8 } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';

import { digest } from '@sacty/contracts/digest';
import type { Request, Result } from '@sacty/contracts/job';
import type { Delta, File, Files } from '@sacty/contracts/worktree';
import { biomeConfig, fail, touchesBiomeConfig } from '@sacty/domain/job';
import { run } from '@sacty/system/process';
import { createFile, deltaPaths, fileData, inScope, materialize, maxFile } from '@sacty/system/worktree';

import { biomeBinary } from '../prompt/implementation.js';

const limitMs = 60_000;

const formatted: ReadonlySet<string> = new Set([
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.cjs',
  '.mjs',
  '.cts',
  '.mts',
  '.css',
]);

/** Another attempt in the same image only helps if something else was the cause. */
const unusable = `作業イメージの整形ツール（${biomeBinary}）がないか、起動できないため、AI を起動する前に止めました。原因は実行環境で、依頼やコードの修正では直りません。運用者がイメージ内で整形ツールの --version が成功することを確かめ、失敗する場合は直したイメージを登録してから新しく依頼してください。この依頼のイメージは固定済みです。一時的な負荷などが原因だった場合だけ、再試行で続けられます。`;

/**
 * Confirms that the formatter starts, before a worker is paid for edits that
 * could not be accepted without it. Returns the problem, or undefined if the
 * formatter starts or no permitted edit can need it.
 *
 * Only the tool of the image runs, once, and it receives nothing of the project.
 * `root` is a private directory. No credential may be below it yet.
 */
export async function checkFormatter(
  request: Request,
  root: string,
  signal?: AbortSignal,
  binary: string = biomeBinary,
): Promise<Result | undefined> {
  if (!canNeedFormatter(request)) return undefined;
  try {
    // A file that exists proves little. The launcher can lack its interpreter
    // or the program for this platform.
    const options = { cwd: root, env: toolEnv(root), signal, timeoutMs: limitMs };
    const { code } = await run(binary, ['--version'], options);
    if (code === 0) return undefined;
  } catch {
    // This says nothing about the image. The worker does not start either, and
    // that reports the interruption.
    if (signal?.aborted) return undefined;
  }
  return fail('environment', unusable);
}

/** Whether formatChanges could have to run the formatter for an edit in the permitted paths. */
function canNeedFormatter(request: Request): boolean {
  if (request.format !== 'biome' || Object.keys(formatSettings(request)).length === 0) return false;
  const { allowed_paths: scope = [] } = request.input;
  // A path that is not a file yet can become a directory with any content.
  const other = (path: string): boolean => Object.hasOwn(request.files, path) && !formatted.has(extname(path));
  return scope.length === 0 || !scope.every(other);
}

/** Without any settings, the project has no format to follow. */
function formatSettings({ files }: Request): Files {
  return Object.fromEntries(Object.entries(files).filter(([name]) => biomeConfig(name)));
}

/** The whole environment of the formatter. */
function toolEnv(home: string): NodeJS.ProcessEnv {
  return { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, CI: 'true' };
}

/**
 * Formats the changed files of an implementation if the request asks for it, and
 * records the changes before and after. Returns the same result if there is
 * nothing to format, also when the change could redefine the rules itself.
 *
 * It removes `home`, which can hold the credential of the implementer. The
 * formatter never sees the workspace `dir`. It works beside it, with nothing but
 * the original settings, and gets each file on stdin.
 */
export async function formatChanges(
  request: Request,
  result: Result,
  dir: string,
  home: string,
  signal?: AbortSignal,
  binary: string = biomeBinary,
): Promise<Result> {
  const { changes = {}, usage } = result;
  if (request.format !== 'biome' || Object.keys(changes).length === 0 || touchesBiomeConfig(changes)) {
    return result;
  }
  try {
    await rm(home, { recursive: true, force: true });
  } catch {
    return { ...fail('workspace', '実装用の一時ホームを回収できません。'), usage };
  }
  const settings = formatSettings(request);
  if (Object.keys(settings).length === 0) return result;

  const limit = AbortSignal.timeout(limitMs);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  const format = { binary, settings, scope: request.input.allowed_paths };
  let after: Map<string, File>;
  try {
    after = await formatFiles(changes, format, dirname(dir), stop);
  } catch {
    const message = 'Biome で整形できません。イメージ内のインストールと実行時間を確認してください。';
    return { ...fail('environment', message), usage };
  }
  if (after.size === 0) return result;
  const candidate: Delta = { ...changes, ...Object.fromEntries(after) };
  return {
    ...result,
    changes: candidate,
    formatting: { before: digest(changes), after: digest(candidate), count: after.size },
  };
}

interface Format {
  binary: string;
  settings: Files;
  scope: readonly string[] | undefined;
}

/** Returns only the files that formatting altered. Throws if the tool cannot be used. */
async function formatFiles(
  changes: Delta,
  { binary, settings, scope }: Format,
  parent: string,
  signal: AbortSignal,
): Promise<Map<string, File>> {
  const altered = new Map<string, File>();
  const area = await mkdtemp(join(parent, 'format-'));
  try {
    const cwd = join(area, 'source');
    await materialize(cwd, settings);
    const env = toolEnv(area);
    for (const name of deltaPaths(changes)) {
      const file = changes[name];
      if (file === null || !formatted.has(extname(name)) || !inScope(name, scope)) continue;
      const input = fileData(file);
      if (!isUtf8(input)) continue;
      const args = ['format', `--stdin-file-path=${name}`];
      const { stdout, code } = await run(binary, args, { cwd, env, input, signal, maxBytes: maxFile });
      // The tool or its interpreter is missing, or a signal ended it.
      if (code >= 127) throw new Error('整形ツールを実行できません');
      // The checks report a file that cannot be parsed better than this step.
      if (code !== 0 || stdout.length === 0 || stdout.equals(input)) continue;
      altered.set(name, createFile(stdout, file.executable));
    }
  } finally {
    await rm(area, { recursive: true, force: true }).catch(() => undefined);
  }
  return altered;
}
