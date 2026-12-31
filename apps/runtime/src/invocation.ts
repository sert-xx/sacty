import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { ProviderName } from '@sacty/contracts/config';
import type { Request } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { supportsDiscovery, validateCredential } from '@sacty/domain/job';
import {
  closes,
  consultationGuide,
  hides,
  type Prohibitions,
  readProhibitions,
} from '@sacty/domain/job/prohibitions';
import { startProblems } from '@sacty/domain/job/start';

import { allowsHelpers } from './helpers/permission.js';
import { claude } from './invocation/claude.js';
import { codex } from './invocation/codex.js';
import { baseEnv } from './invocation/environment.js';
import { patchFiles, ProhibitionError, withPermittedFiles } from './invocation/prohibitions.js';
import { type Access, helperServer, helperTool, type Provider, wireName } from './invocation/provider.js';
import { guideFiles, prompt, smallInventory } from './prompt.js';
import { lookupCandidates, lookupDiscovery, lookupSources, sourceIndex } from './sources.js';

export { baseEnv } from './invocation/environment.js';
export { ProhibitionError, withPermittedFiles } from './invocation/prohibitions.js';

export interface Invocation {
  command: string;
  args: string[];
  /** The whole environment of the CLI. It holds the credential. */
  env: NodeJS.ProcessEnv;
  input: string;
  /** Where the CLI writes its answer. Empty if it prints the answer. */
  last: string;
  /** The CLI prints its whole work, and only the end of it is needed. */
  streamed: boolean;
}

/** What the caller has prepared beside the request, and what it does with the result. */
export interface Support {
  /** The files of the packed skills that the material names. A consultation reads them through the lookup. */
  pack?: Files | undefined;
  /** The path of the list of helpers that the adopted skills may start. Not set without any. */
  helpers?: string | undefined;
  /**
   * The caller rejects every result that changes a path for which `forbidsChange`
   * holds. Without this promise no implementation starts under such a rule.
   */
  checksChanges?: boolean;
}

/**
 * The limit for the output of a CLI in bytes. Codex prints every event of its turn.
 * If only the end of the output is needed, this is the limit for a single line.
 */
export const maxAgentOutput = 8 * 1024 * 1024;

/** A consultation cannot read its material. The message is shown to people. */
export class SourceIndexError extends Error {
  constructor() {
    super('選択した資料を相談用に準備できません。空き容量と実行環境を確認してください。');
    this.name = 'SourceIndexError';
  }
}

const providers: Readonly<Record<ProviderName, Provider>> = { claude, codex };

const noSources = '\n参照できるファイルはありません。依頼文と明示された資料だけが根拠です。\n';
const lookupHint = `\n選択済みのテキストは ${wireName} の lookup で読めます。list は名前一覧、read は相対パスの内容、search は全体検索です。pattern は JavaScript の正規表現で、offset は読み飛ばす件数です。\n`;
const discoveryHint = `\n手本になる近い機能と、同じ入力を使う別の経路やテストを必要に応じて探してください。${wireName} の lookup で operation=related とし、画面の文言や識別子を空白で区切って pattern に渡すと、関連しそうなコードを探せます。候補は依頼や修正対象を増やす根拠になりません。採用前に原文を確認してください。\n`;
const rankedHint = 'related では正規表現を使いません。read と search は limit で短く取得できます。\n';
const candidatesHint =
  'lookup はこの工程の開始時点の候補だけを返します。失敗しても通常の探索を続け、現在の内容や編集結果は作業ファイルで確認してください。\n';

const hiddenHint =
  '\n規約で読み取りを禁止された対象は、あっても渡していません。見つからないことを、存在しない根拠にしないでください。判断に必要なら、確認できていないこととして伝えてください。\n';

/** A consultation cannot return a proposal together with open points, so they have another place there. */
const narrowedHint =
  '\n渡しているのは、リポジトリのうち source_paths の範囲だけです。範囲の外にも、呼び出し元、テスト、設定があるかもしれません。一覧や検索で見つからないことを、存在しない、使われていないと判断する根拠にしないでください。範囲の外への影響が結論を左右するときだけ、そこは未確認だと短く伝えてください。変更の提案では、approach の該当する項目に添えます。範囲が限られることだけを理由に、作業を止めたり、質問や保留にしたりしないでください。source_paths は変更の許可ではありません。\n';
const helperHint = `\nスキルの補助のうち実行できるものは、${helperServer} の ${helperTool} で起動できます。失敗した場合は結果を推測で補わず、失敗として伝えてください。\n`;
const helperLimit = '規約で禁止された操作の代わりに、補助を使わないでください。\n';
const noHelperHint =
  '\n規約の禁止があるため、この工程ではスキルの補助を起動できません。必要な結果を推測で補わず、できなかったこととして伝えてください。\n';

/**
 * Prepares the CLI of one attempt. `home` must be an empty private directory.
 * The caller starts the command in the workspace `dir`, where nothing is
 * written, so that neither a credential nor a setting becomes part of a change.
 * Throws a ProhibitionError if a rule of the project would not hold.
 */
export async function prepare(
  received: Request,
  dir: string,
  home: string,
  guide: string,
  { checksChanges = false, helpers, pack }: Support = {},
): Promise<Invocation> {
  const { agent, credential, stage } = received;
  if (agent.provider === '' || credential === undefined) {
    throw new Error('AI の担当と認証情報が必要です');
  }
  validateCredential(credential, agent.provider);
  const consultation = stage === 'respond';
  const shownGuide = consultation ? consultationGuide : guide;
  const prohibitions = readProhibitions(received);
  checkProhibitions(received, prohibitions, { dir, guide: shownGuide }, { checksChanges, pack });
  // The files of a consultation only ever arrive through the prompt and the lookup.
  const request = consultation ? withPermittedFiles(received) : received;

  const tmp = join(home, 'tmp');
  await mkdir(tmp, { mode: 0o700 });
  const searchable = !prohibitions.tools.has('Grep');
  const access = consultation
    ? await frozenAccess(request, home, searchable, pack)
    : await fileAccess(request, home, searchable);
  const notes: string[] = [];
  let started: string | undefined;
  // A choice receives neither files nor skills.
  if (stage !== 'choose') {
    if (received.input.source_paths !== undefined) notes.push(narrowedHint);
    if (prohibitions.paths.some(({ host, tool }) => tool === 'Read' && !host)) notes.push(hiddenHint);
    if (helpers !== undefined) {
      if (allowsHelpers(received, pack)) started = helpers;
      notes.push(started === undefined ? noHelperHint : helperHint);
      const restricted = received.context.denials?.some(({ provider }) => provider === agent.provider);
      if (started !== undefined && restricted === true) notes.push(helperLimit);
    }
    const { commands } = prohibitions;
    if (!access.complete && commands.length > 0) notes.push(commandHint(commands));
  }
  const {
    args,
    env,
    last,
    streamed = false,
  } = await providers[agent.provider]({
    request,
    agent,
    credential,
    home,
    guide: shownGuide,
    consulting: consultation || stage === 'choose',
    access,
    prohibitions,
    helpers: started,
  });
  return {
    command: agent.provider,
    args,
    env: { ...baseEnv(home, tmp), ...env },
    input: prompt(request, shownGuide, access.inventory + notes.join('')),
    last,
    streamed,
  };
}

/** The CLI only refuses the direct call, so the worker has to know what is meant. */
function commandHint(commands: readonly string[][]): string {
  const list = JSON.stringify(commands.map((command) => command.join(' ')));
  return `\n規約により、次の語で始まるコマンドは実行できません。書き方を変えたり、スクリプトやスキルの補助を通したりして、同じ操作をしないでください。必要なら、できなかったこととして伝えてください。\n${list}\n`;
}

/** Refuses what neither the choice of the tools nor a later check could still prevent. */
function checkProhibitions(
  request: Request,
  prohibitions: Prohibitions,
  { dir, guide }: { dir: string; guide: string },
  { checksChanges = false, pack }: Support,
): void {
  const { input, stage } = request;
  const { paths } = prohibitions;
  const problem = startProblems(request).at(0);
  if (problem !== undefined) throw new ProhibitionError(problem);
  if (stage === 'choose') return;
  const authoring = stage === 'implement';
  if (stage !== 'respond') {
    if (withPermittedFiles(request) !== request) {
      throw new ProhibitionError('読み取りを禁止されたファイルが、作業場所に残っています。');
    }
    // A file with an unremarkable name stands for all the others.
    if (closes(prohibitions, authoring ? 'Edit' : 'Read', join(dir, '-'))) {
      throw new ProhibitionError('絶対パスの禁止が、作業場所の全体に及びます。');
    }
  }
  const documents = Object.keys(guideFiles(request, pack));
  if (documents.some((name) => closes(prohibitions, 'Read', join(guide, name)))) {
    throw new ProhibitionError('絶対パスの禁止が、スキルや差分などの必要な資料に及びます。');
  }
  if (patchFiles(input.patch ?? '').some((name) => hides(prohibitions, name))) {
    throw new ProhibitionError('確認する差分に、読み取りを禁止されたファイルが含まれます。');
  }
  if (authoring && !checksChanges && paths.some(({ host }) => !host)) {
    throw new ProhibitionError(
      'この実行先は、変更を禁止されたファイルが変わっていないことを確かめられません。',
    );
  }
}

/** A consultation reads the selected text through the lookup, and nothing else. */
async function frozenAccess(
  request: Request,
  home: string,
  searchable: boolean,
  pack: Files | undefined,
): Promise<Access> {
  let index: string;
  try {
    index = await sourceIndex(request, home, pack);
  } catch {
    throw new SourceIndexError();
  }
  const access = { complete: true, listed: true };
  if (index === '') return { ...access, inventory: noSources };
  if (!searchable) {
    throw new ProhibitionError('資料を読むための道具が検索を兼ねるため、検索の禁止と両立しません。');
  }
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
async function fileAccess(request: Request, home: string, searchable: boolean): Promise<Access> {
  const { complete, text } = smallInventory(request);
  const access = { complete, listed: text !== '', inventory: text };
  const discovering = request.discovery === true && supportsDiscovery(request.stage) && searchable;
  if (!discovering || complete) return access;
  // The usual tools still work without the copy.
  const index = await sourceIndex(request, home).catch(() => '');
  if (index === '') return access;
  return {
    ...access,
    inventory: text + discoveryHint + candidatesHint,
    lookup: { mode: lookupCandidates, index, required: false },
  };
}
