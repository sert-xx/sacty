import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { ProviderName } from '@sacty/contracts/config';
import type { Request } from '@sacty/contracts/job';
import { supportsDiscovery, validateCredential } from '@sacty/domain/job';

import { claude } from './invocation/claude.js';
import { codex } from './invocation/codex.js';
import { type Access, type Provider, wireName } from './invocation/provider.js';
import { prompt, smallInventory } from './prompt.js';
import { lookupCandidates, lookupDiscovery, lookupSources, sourceIndex } from './sources.js';

export interface Invocation {
  command: string;
  args: string[];
  /** The whole environment of the CLI. It holds the credential. */
  env: NodeJS.ProcessEnv;
  input: string;
  /** Where the CLI writes its answer. Empty if it prints the answer. */
  last: string;
}

/** The limit for the output of a CLI in bytes. Codex prints every event of its turn. */
export const maxAgentOutput = 8 * 1024 * 1024;

/** A consultation cannot read its material. The message is shown to people. */
export class SourceIndexError extends Error {
  constructor() {
    super('選択した資料を相談用に準備できません。空き容量と実行環境を確認してください。');
    this.name = 'SourceIndexError';
  }
}

const providers: Readonly<Record<ProviderName, Provider>> = { claude, codex };

/** The skills of a consultation only exist in the frozen text, below this name. */
const virtualGuide = '/guide';

const noSources = '\n参照できるファイルはありません。依頼文と明示された資料だけが根拠です。\n';
const lookupHint = `\n選択済みのテキストは ${wireName} の lookup で読めます。list は名前一覧、read は相対パスの内容、search は全体検索です。pattern は JavaScript の正規表現で、offset は読み飛ばす件数です。\n`;
const discoveryHint = `\n手本になる近い機能と、同じ入力を使う別の経路やテストを必要に応じて探してください。${wireName} の lookup で operation=related とし、画面の文言や識別子を空白で区切って pattern に渡すと、関連しそうなコードを探せます。候補は依頼や修正対象を増やす根拠になりません。採用前に原文を確認してください。\n`;
const rankedHint = 'related では正規表現を使いません。read と search は limit で短く取得できます。\n';
const candidatesHint =
  'lookup はこの工程の開始時点の候補だけを返します。失敗しても通常の探索を続け、現在の内容や編集結果は作業ファイルで確認してください。\n';

/** Passes on nothing but the search path, so that no setting or secret of this process leaks. */
export function baseEnv(home: string, tmp: string): NodeJS.ProcessEnv {
  const { PATH } = process.env;
  return {
    ...(PATH !== undefined && { PATH }),
    HOME: home,
    TMPDIR: tmp,
    LANG: 'C.UTF-8',
    CI: '1',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
}

/**
 * Prepares the CLI of one attempt. `home` must be an empty private directory.
 * The caller starts the command in the workspace `_dir`, where nothing is
 * written, so that neither a credential nor a setting becomes part of a change.
 */
export async function prepare(
  request: Request,
  _dir: string,
  home: string,
  guide: string,
): Promise<Invocation> {
  const { agent, credential, stage } = request;
  if (agent.provider === '' || credential === undefined) {
    throw new Error('AI の担当と認証情報が必要です');
  }
  validateCredential(credential, agent.provider);
  const tmp = join(home, 'tmp');
  await mkdir(tmp, { mode: 0o700 });
  const access = stage === 'respond' ? await frozenAccess(request, home) : await fileAccess(request, home);
  const shownGuide = stage === 'respond' ? virtualGuide : guide;
  const { args, env, last } = await providers[agent.provider]({
    request,
    agent,
    credential,
    home,
    guide: shownGuide,
    consulting: stage === 'respond' || stage === 'choose',
    access,
  });
  return {
    command: agent.provider,
    args,
    env: { ...baseEnv(home, tmp), ...env },
    input: prompt(request, shownGuide, access.inventory),
    last,
  };
}

/** A consultation reads the selected text through the lookup, and nothing else. */
async function frozenAccess(request: Request, home: string): Promise<Access> {
  let index: string;
  try {
    index = await sourceIndex(request, home);
  } catch {
    throw new SourceIndexError();
  }
  const access = { complete: true, listed: true };
  if (index === '') return { ...access, inventory: noSources };
  const inventory = smallInventory(request).text + lookupHint;
  if (request.discovery !== true || Object.keys(request.files).length === 0) {
    return { ...access, inventory, lookup: { mode: lookupSources, index, required: true } };
  }
  return {
    ...access,
    inventory: inventory + discoveryHint + rankedHint,
    lookup: { mode: lookupDiscovery, index, required: true },
  };
}

/** The workspace stays the source of truth. A lookup only adds candidates. */
async function fileAccess(request: Request, home: string): Promise<Access> {
  const { complete, text } = smallInventory(request);
  const access = { complete, listed: text !== '', inventory: text };
  if (request.discovery !== true || !supportsDiscovery(request.stage) || complete) return access;
  // The usual tools still work without the copy.
  const index = await sourceIndex(request, home).catch(() => '');
  if (index === '') return access;
  return {
    ...access,
    inventory: text + discoveryHint + candidatesHint,
    lookup: { mode: lookupCandidates, index, required: false },
  };
}
