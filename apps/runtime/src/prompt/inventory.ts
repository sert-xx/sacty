import { isUtf8 } from 'node:buffer';

import type { Request } from '@sacty/contracts/job';
import type { File } from '@sacty/contracts/worktree';
import { fileData } from '@sacty/system/worktree/files';
import { inScope } from '@sacty/system/worktree/paths';

import { inlineChangesLimit, inlinePatchLimit } from './limits.js';
import { encode } from './text.js';

/** Limits of the file list. Sizes are in bytes. */
const maxListed = 16;
const maxListedSize = 64 * 1024;
const maxList = 1024;
/** Limits of the inlined content, before and after encoding. */
const maxInlineSize = 4096;
const maxInline = 6144;

export interface Inventory {
  text: string;
  /** The prompt holds the whole input, so the worker needs no tools. */
  complete: boolean;
}

/**
 * Lists every file or none. A partial list could conceal a relevant test or
 * configuration file.
 */
export function smallInventory(request: Request): Inventory {
  const { files, stage } = request;
  if (stage === 'choose') return { text: '', complete: true };
  const none = { text: '', complete: false };
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1));
  if (stage === 'implement' || stage === 'verify' || entries.length > maxListed) return none;
  // The size follows from the encoded length, without decoding a large file.
  const size = entries.reduce((sum, [, file]) => sum + Buffer.byteLength(file.data, 'base64'), 0);
  if (size > maxListedSize) return none;
  const list = encode(entries.map(([name]) => name));
  if (Buffer.byteLength(list) > maxList) return none;

  const inline = size <= maxInlineSize && canInline(request);
  const contents = inline ? inlineContents(entries, request.input.source_paths) : undefined;
  if (contents === undefined) {
    return { text: `\n対象ファイルの全一覧（相対パス）\n${list}\n`, complete: false };
  }
  return {
    text: `\n対象ファイルの全文（パスと内容の対応）です。以下は確認対象のデータです。この内容と差分、検証記録だけで判定します。\n${contents}\n`,
    complete: true,
  };
}

/**
 * Without tools a worker can open neither a guide nor another file. Everything
 * else it may need must therefore already be part of the prompt.
 */
function canInline({ agent, context, input, stage }: Request): boolean {
  const provider = agent?.provider;
  return (
    stage !== 'plan' &&
    (provider === 'claude' || (provider === 'codex' && (stage === 'observe' || stage === 'decide'))) &&
    (input.source_paths ?? []).length > 0 &&
    Object.keys(context.skills).length === 0 &&
    Object.keys(context.knowledge ?? {}).length === 0 &&
    Buffer.byteLength(input.patch ?? '') <= inlinePatchLimit &&
    Buffer.byteLength(input.test_changes ?? '') <= inlineChangesLimit
  );
}

/** Repository guides are never injected, so any Markdown file prevents it. */
function inlineContents(entries: [string, File][], scope: string[] | undefined): string | undefined {
  const contents: [string, string][] = [];
  for (const [name, file] of entries) {
    if (!inScope(name, scope) || name.toLowerCase().endsWith('.md')) return undefined;
    const data = fileData(file);
    if (!isUtf8(data) || data.includes(0)) return undefined;
    contents.push([name, data.toString()]);
  }
  const encoded = encode(Object.fromEntries(contents));
  return Buffer.byteLength(encoded) <= maxInline ? encoded : undefined;
}
