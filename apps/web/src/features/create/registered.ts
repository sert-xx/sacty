// Git で登録したプロジェクトへの依頼を、確認した定義に照らす処理。通信はしない。
// 対象の決め方はサーバーが改めて判断する。ここでは、送る前に人へ示せることだけを扱う。
import { lookup } from '@/lib/lookup';
import { recipientNames } from '@/lib/recipients';
import type { ProjectFault, ProjectPreview, TaskMode } from '@/lib/types';

/** 作業対象が決まらないと始められない種類。ほかは、対象を選んだときだけコードを読む。 */
const codeModes: readonly string[] = ['inspect', 'plan', 'quick', 'auto', 'prepare'] satisfies TaskMode[];

export const needsCode = (mode: string): boolean => codeModes.includes(mode);

export interface Targets {
  /** この依頼で選べる対象。定義に書かれた順。 */
  usable: string[];
  /** 相談や調査でだけ選べる対象と、ほかの依頼に使えない理由。 */
  readable: [name: string, fault: ProjectFault][];
  /** どの依頼でも選べない対象と理由。ほかの 2 つと名前は重ならない。 */
  broken: [name: string, fault: ProjectFault][];
}

/** coding は、作業環境が要る依頼（needsCode の種類）かどうか。ほかの依頼は、対象を読めれば足りる。 */
export function targetsOf(
  { definition, faults = {}, read_only: limited = {} }: ProjectPreview,
  coding: boolean,
): Targets {
  const broken = { ...definition.faults, ...faults };
  const names = Object.keys(definition.targets).filter((name) => !Object.hasOwn(broken, name));
  return {
    usable: coding ? names.filter((name) => !Object.hasOwn(limited, name)) : names,
    readable: Object.entries(limited).filter(([name]) => names.includes(name)),
    broken: Object.entries(broken),
  };
}

/** 相談や調査でだけ選べる対象なら、ほかの依頼に使えない理由。 */
export function limitOf({ readable }: Targets, target: string): string {
  return readable.find(([name]) => name === target)?.[1].message ?? '';
}

/** 選んだ対象の Git とブランチ。似た名前の対象を取り違えないよう、依頼の前に示す。 */
export function targetPlace(preview: ProjectPreview | undefined, target: string): string {
  const found = lookup(preview?.definition.targets ?? {}, target);
  return found ? `${found.repository} · ${found.branch ?? '既定のブランチ'}` : '';
}

/** 使うスキルの補助ファイルを渡せる実行先か。渡せない実行先では、相談も含めて受け付けられない。 */
export function takesPack({ pack_backends: able }: ProjectPreview, backend: string): boolean {
  return able === undefined || able.includes(backend);
}

/** 注意の要点。先頭の 1 文だけで意味が通るように、サーバーが書いている。 */
export const headline = (text: string): string => text.split('。', 1)[0];

const githubPattern =
  /^(?:https:\/\/|ssh:\/\/(?:[^/@]+@)?|[^/:@]+@)github\.com(?::\d+)?[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/i;

/** github.com のリポジトリを、比べられる「所有者/名前」にする。ほかの場所なら空文字列。 */
export function githubName(url: string): string {
  return githubPattern.exec(url)?.[1]?.toLowerCase() ?? '';
}

export interface IssueLink {
  github: string;
  number: number;
}

/** サーバーと同じ形だけを読む。コメントへのリンクのような続きがある URL は受け取らない。 */
export function readIssueUrl(url: string): IssueLink | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9]\d{0,9})$/.exec(url.trim());
  const [, github, number] = match ?? [];
  if (!github || !number || Number(number) > 2147483647) return null;
  return { github: github.toLowerCase(), number: Number(number) };
}

/**
 * 1 つに決まる対象。不備のある対象も数え、残った 1 つを黙って選ばない。
 * github を渡すと、そのリポジトリの対象に絞る。
 */
export function onlyTarget(preview: ProjectPreview, coding: boolean, github?: string): string {
  const { targets, faults = {} } = preview.definition;
  const matching = Object.keys(targets).filter(
    (name) => github === undefined || githubName(targets[name].repository) === github,
  );
  // 定義に不備がある対象は、どのリポジトリのものか分からないので、いつも候補に数える。
  if (matching.length + Object.keys(faults).length !== 1) return '';
  return targetsOf(preview, coding).usable.find((name) => name === matching[0]) ?? '';
}

/** 選べる対象のうち、GitHub の Issue を読み込めるもののリポジトリ。 */
export function issueRepositories(preview: ProjectPreview, coding: boolean): Record<string, string> {
  const { targets } = preview.definition;
  const { usable } = targetsOf(preview, coding);
  const names = usable.map((name) => [name, githubName(targets[name].repository)]);
  return Object.fromEntries(names.filter(([, repository]) => repository));
}

/** 前に見せた内容からの変更点。送信が食い違いで断られた後に、何を確認し直すかを示す。 */
export function changesBetween(before: ProjectPreview, after: ProjectPreview): string[] {
  // 読むだけの対象も選べるものとして比べ、ほかの依頼にも使えるかの違いは別に示す。
  const old = targetsOf(before, false);
  const now = targetsOf(after, false);
  const limited = (targets: Targets, name: string) => limitOf(targets, name) !== '';
  const listed = (targets: Targets, name: string) =>
    targets.usable.includes(name) || targets.broken.some(([broken]) => broken === name);
  const setting = ({ definition }: ProjectPreview, name: string) => JSON.stringify(definition.targets[name]);
  // 名前が同じでもリポジトリが違えば別の作業先なので、新しい場所を示す。
  const describe = (name: string) => {
    const { repository } = after.definition.targets[name];
    const moved = repository !== before.definition.targets[name].repository;
    return `作業対象 ${name} の${moved ? `リポジトリが ${repository} に` : '設定が'}変わりました`;
  };
  const receiving = ({ recipients }: ProjectPreview) => JSON.stringify(recipients ?? []);
  const receivers = recipientNames(after.recipients);
  // 運用者の許可は定義の外で変わる。版が同じでも、使えるかどうかは比べる。
  const changes = [
    // 件数が多いと後ろは畳まれるので、依頼とコードを受け取る相手は先頭で知らせる。
    ...(receiving(before) === receiving(after)
      ? []
      : [receivers ? `AI の送信先が ${receivers}に変わりました` : 'AI の送信先がなくなりました']),
    ...now.usable
      .filter((name) => !old.usable.includes(name))
      .map((name) => {
        const change = listed(old, name) ? '使えるようになりました' : '加わりました';
        return `作業対象 ${name} が${change}${limited(now, name) ? '（相談や調査だけ）' : ''}`;
      }),
    ...now.usable
      .filter((name) => old.usable.includes(name) && limited(old, name) !== limited(now, name))
      .map((name) =>
        limited(now, name)
          ? `作業対象 ${name} は、相談や調査だけに使えるようになりました`
          : `作業対象 ${name} を、コードを変える依頼にも使えるようになりました`,
      ),
    ...old.usable
      .filter((name) => !now.usable.includes(name))
      .map((name) => `作業対象 ${name} が${listed(now, name) ? '使えなくなりました' : 'なくなりました'}`),
    ...now.usable
      .filter((name) => old.usable.includes(name) && setting(before, name) !== setting(after, name))
      .map(describe),
  ];
  if (before.url !== after.url) changes.push(`登録した Git の場所が ${after.url} に変わりました`);
  const guidance = ({ context }: ProjectPreview) => JSON.stringify([context?.digest, context?.record]);
  if (guidance(before) !== guidance(after)) changes.push('規約の内容が変わりました');
  if (changes.length || before.preview === after.preview) return changes;
  return ['プロジェクトの定義が変わりました'];
}
