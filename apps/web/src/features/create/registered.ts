// Git で登録したプロジェクトへの依頼を、確認した定義に照らす処理。通信はしない。
// 対象の決め方はサーバーが改めて判断する。ここでは、送る前に人へ示せることだけを扱う。
import { lookup } from '@/lib/lookup';
import { recipientNames } from '@/lib/recipients';
import type { ProjectFault, ProjectPreview, TargetDefinition, TaskMode } from '@/lib/types';

/** 作業対象が決まらないと始められない種類。ほかは、対象を選んだときだけコードを読む。 */
const codeModes: readonly string[] = ['inspect', 'plan', 'quick', 'auto', 'prepare'] satisfies TaskMode[];

export const needsCode = (mode: string): boolean => codeModes.includes(mode);

/** 1 行の案内に並べるパスの件数。 */
const shownPaths = 3;
/** 加わった指定は見落とすと困るので多めに並べる。知らせは全文が読み上げられるため、全件は並べない。 */
const shownAdded = 5;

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

/** コードを、対象の URL ではなく、サービス側に用意したコピーから読むか。伝えない前の版のサーバーでは false。 */
export const isLocal = ({ local = [] }: Pick<ProjectPreview, 'local'>, target: string): boolean =>
  local.includes(target);

/**
 * 選んだ対象のコードを読む Git、ブランチと、絞られた取得範囲。対象や渡す範囲を取り違えないよう、依頼の前に示す。
 * サービス側のコピーを読む対象では、対象の URL を取得元のように見せない。
 */
export function targetPlace(preview: ProjectPreview | undefined, target: string): string {
  const found = lookup(preview?.definition.targets ?? {}, target);
  if (!preview || !found) return '';
  const { branch = '既定のブランチ', repository, source_paths: sources } = found;
  const local = isLocal(preview, target);
  const range = sources ? [`取得範囲 ${shortPaths(sources)}`] : [];
  const place = [local ? 'サービス側のローカル Git' : repository, branch, ...range].join(' · ');
  return local ? `${place}（対象の URL ${repository} から直接は取得しません）` : place;
}

/** 取得範囲の要点。全件は「実行の設定・変更範囲」に出る。 */
export function shortPaths(paths: string[], shown = shownPaths): string {
  const rest = paths.length - shown;
  return `${paths.slice(0, shown).join('、')}${rest > 0 ? ` ほか ${rest} 件` : ''}`;
}

type Ranges = Pick<TargetDefinition, 'repository' | 'source_paths' | 'allowed_paths'>;

/** 前に見せた対象から変わった範囲。取得と変更は別の許可なので、分けて示す。 */
export function rangeChanges(before: Ranges, after: Ranges): string[] {
  // 変更範囲が同じでも、AI に渡る範囲は変わる。
  const fetched = rangeChange('取得範囲', before.source_paths, after.source_paths);
  // 省かれた変更範囲は取得範囲に従う。同じパスを 2 度は並べない。
  if (fetched.length && !before.allowed_paths && !after.allowed_paths)
    return [...fetched, '変更範囲も同じように変わりました'];
  const editable = ({ allowed_paths: allowed, source_paths: sources }: Ranges) => allowed ?? sources;
  const edited = rangeChange('変更範囲', editable(before), editable(after));
  const same = !fetched.length && !edited.length;
  if (before.repository === after.repository || same) return [...fetched, ...edited];
  // 移動と一緒に範囲も変わったら、変わらない側も添え、移動先で取得と変更がどうなるかを揃えて示す。
  return [
    ...(fetched.length ? fetched : [currentRange('取得範囲', after.source_paths)]),
    ...(edited.length ? edited : [currentRange('変更範囲', editable(after))]),
  ];
}

/** 今の範囲の要点。省くときは、全件を読める場所も示す。 */
function currentRange(label: string, paths: string[] | undefined): string {
  if (!paths) return `今の${label}はリポジトリ全体です`;
  const place = paths.length > shownPaths ? '（全件は、この対象の「実行の設定・変更範囲」）' : '';
  return `今の${label}は ${shortPaths(paths)} です${place}`;
}

/** 範囲の変更点。今の範囲を省くときは、省いた所の変更を見落とさないよう、違いを先に示す。 */
function rangeChange(label: string, before: string[] | undefined, after: string[] | undefined): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const current = currentRange(label, after);
  if (!after || after.length <= shownPaths) return [current];
  return [...pathChanges(label, before, after), current];
}

/** 書かれた指定の違いだけを示す。親子のパスが重なることもあるので、許可が増えたか減ったかは述べない。 */
function pathChanges(label: string, before: string[] | undefined, after: string[]): string[] {
  if (!before) return [`前の${label}はリポジトリ全体でした`];
  const added = after.filter((path) => !before.includes(path));
  const removed = before.filter((path) => !after.includes(path));
  if (!added.length && !removed.length) return [`${label}は並び順だけが変わりました`];
  return [
    ...(added.length ? [`${label}に加わった指定は ${shortPaths(added, shownAdded)} です`] : []),
    ...(removed.length ? [`${label}からなくなった指定は ${shortPaths(removed)} です`] : []),
  ];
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
    const target = after.definition.targets[name];
    const earlier = before.definition.targets[name];
    const { repository } = target;
    const moved = repository !== earlier.repository;
    const change = `作業対象 ${name} の${moved ? `リポジトリが ${repository} に` : '設定が'}変わりました`;
    return [change, ...rangeChanges(earlier, target)].join('。');
  };
  // どこから読み、どこへ書き込むかは、定義が同じでも運用者の設定で変わる。
  const moves = (name: string): string[] => {
    const local = isLocal(after, name);
    const pull = lookup(after.pr_first ?? {}, name);
    const { repository } = after.definition.targets[name];
    const place = local ? 'サービス側のローカル Git' : `対象の URL ${repository}`;
    return [
      ...(local === isLocal(before, name)
        ? []
        : [`作業対象 ${name} のコードを読む場所が、${place} に変わりました`]),
      // 読むだけの対象では PR を作らないので、作成先にも触れない。
      ...(limited(now, name) || pull === lookup(before.pr_first ?? {}, name)
        ? []
        : [
            pull
              ? `作業対象 ${name} の変更を、差分の承認の前に ${pull} のドラフト PR にするようになりました`
              : `作業対象 ${name} の変更から、ドラフト PR を自動では作らなくなりました`,
          ]),
    ];
  };
  const receiving = ({ recipients }: ProjectPreview) => JSON.stringify(recipients ?? []);
  const receivers = recipientNames(after.recipients);
  // 運用者の許可は定義の外で変わる。版が同じでも、使えるかどうかは比べる。
  const changes = [
    // 件数が多いと後ろは畳まれるので、依頼とコードを受け取る相手は先頭で知らせる。
    ...(receiving(before) === receiving(after)
      ? []
      : [receivers ? `AI の送信先が ${receivers}に変わりました` : 'AI の送信先がなくなりました']),
    ...now.usable.filter((name) => old.usable.includes(name)).flatMap(moves),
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
