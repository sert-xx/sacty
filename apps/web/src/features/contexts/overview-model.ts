// プロジェクトの概要で使う、画面に依存しない処理。通信はしない。
// 示せるのは今の設定だけで、許可と接続はサーバーが受付と書き込みの前に改めて確かめる。
import { lookup } from '@/lib/lookup';
import { initialProject, projectNames } from '@/lib/projects';
import { recipientNames } from '@/lib/recipients';
import type { Catalog, CatalogProject, CatalogRecipient, ProjectPreview } from '@/lib/types';

/**
 * 表示するプロジェクト。選んだものが今の設定になければ、別のものに黙って替えず missing で伝える。
 * まだ選んでいなければ、Git を読まずに示せるものだけを初期値にする。
 */
export function shownProject(
  catalog: Pick<Catalog, 'projects' | 'registered'>,
  picked: string,
): { project: string; missing: string } {
  if (!picked) return { project: initialProject(catalog), missing: '' };
  return projectNames(catalog).includes(picked)
    ? { project: picked, missing: '' }
    : { project: '', missing: picked };
}

/** 依頼がデモ応答だけで動くか。some は、受付時に決まる作業環境による。 */
export type Demo = 'none' | 'some' | 'all';

/** 作業環境を使う依頼では、そのイメージが実行先のものに代わる。 */
export function projectDemo(
  { backends }: Pick<Catalog, 'backends'>,
  { backends: names, environments }: Pick<CatalogProject, 'backends' | 'environments'>,
): Demo {
  const images = names.flatMap((name) => {
    const backend = lookup(backends, name);
    const used = environments.map((item) => Boolean(backend?.demo_environments?.includes(item)));
    return environments.length === 1 ? used : [...used, Boolean(backend?.demo)];
  });
  if (!images.includes(true)) return 'none';
  return images.includes(false) ? 'some' : 'all';
}

/** 登録したプロジェクトの基本の作業環境は、実際の AI を使うことがある。デモ応答だけとは断定しない。 */
export function previewDemo({ backends }: Pick<Catalog, 'backends'>, preview: ProjectPreview): Demo {
  const { base_environment: base, targets } = preview.definition;
  const used = [
    base,
    ...Object.values(targets).flatMap(({ environments = [] }) => environments),
    ...Object.values(preview.environments ?? {}).flat(),
  ];
  const possible = Object.values(backends).some(
    ({ demo, demo_environments: simulated = [] }) => demo || used.some((name) => simulated.includes(name)),
  );
  return possible ? 'some' : 'none';
}

/** 新しい依頼を受け取り得る AI。分からないときに、送らないとは書かない。 */
export function receiverNote(recipients: readonly CatalogRecipient[] | undefined, demo: Demo): string {
  if (demo === 'all') return 'AI には送りません。デモ応答だけを返します。';
  if (!recipients) return '画面からは確認できません。運用者に確かめてください。';
  if (!recipients.length) return '送信先はありません。AI の接続がないか、デモ応答だけの設定です。';
  const names = recipientNames(recipients);
  if (recipients.length === 1) return names;
  return `${names}。先頭から使い、使えない工程は残りへ自動で引き継ぐことがあります。`;
}

/** 渡す内容を示すか。分からないときは、渡り得るものとして示す。 */
export const maySend = (recipients: readonly CatalogRecipient[] | undefined, demo: Demo): boolean =>
  demo !== 'all' && recipients?.length !== 0;

export const demoNote =
  'デモ応答で動く工程は AI に送りません。デモ応答になり得る依頼では、PR も自動では作りません。';

/** 差分を承認する前に、GitHub へ書き込む宛先。 */
export const draftNote = (repository: string): string =>
  `検証と内部の判断に合格した変更を、承認の前に ${repository} のドラフト PR にします。承認は GitHub でのマージです。`;

/** 接続先があるだけでは、PR を自動で作るとは書かない。 */
export function pullNote({ github, pr_first }: Pick<CatalogProject, 'github' | 'pr_first'>): string {
  if (!github) return '変更の PR は作りません。承認した変更は、パッチで受け取ります。';
  return pr_first ? draftNote(github) : `接続先は ${github} ですが、今の設定では自動で作りません。`;
}

/** コードを読む場所。GitHub に接続していても、手元の Git を読む設定では GitHub から読むとは書かない。 */
export function sourcePlace({ branch, github, source }: CatalogProject): string {
  const place = source === 'github' ? `GitHub の ${github}` : 'サービス側のローカル Git';
  return branch ? `${place} · ${branch}` : place;
}

/** 設定に直接書いたプロジェクトに頼めること。 */
export function projectUse({ backends, source }: CatalogProject, orchestrated: boolean): string {
  if (!backends.length) return '使える実行先がないため、今は依頼できません。';
  if (source === 'notes') return '調査・企画・下書き。コードは読まず、変更もしません。';
  return orchestrated ? '調査・企画・下書きと、コードの変更' : 'コードの変更';
}

export function limitNote({ max_files, max_lines }: CatalogProject): string {
  const limits = [
    ...(max_files ? [`${max_files} ファイル`] : []),
    ...(max_lines ? [`追加と削除の合計 ${max_lines} 行`] : []),
  ];
  return limits.join('、');
}

/** 読み取る範囲より狭い変更範囲。空なら、読み取る範囲の全体を変更できる。同じパスを 2 度は並べない。 */
export function narrowed(allowed: string[], sources: string[]): string[] {
  return JSON.stringify(allowed) === JSON.stringify(sources) ? [] : allowed;
}

export interface TargetPlace {
  repository: string;
  /** コードを repository からではなく、サービス側に用意したコピーから読む。 */
  local: boolean;
  branch: string;
  /** 空なら、リポジトリ全体。 */
  sources: string[];
  /** コードを変えられる対象だけにある。allowed が空なら、読み取る範囲の全体。 */
  change?: { allowed: string[]; environments: string[]; pull: string };
}

export interface TargetView {
  name: string;
  /** この対象に頼めること。ほかの理由で受付が止まる間は、使えるとは書かずに空にする。 */
  use: string;
  /** 使い方が限られる理由と、直す人。 */
  reason: string;
  /** 使えない対象にはない。許可されていないリポジトリや宛先を、作業先のように見せない。 */
  place?: TargetPlace;
}

const unusable = '今は使えません';

/** Git で登録したプロジェクトの作業対象。定義の順に並べ、使えないものを最後に置く。 */
export function targetViews(preview: ProjectPreview, orchestrated: boolean): TargetView[] {
  const { context_fault, definition, environments = {}, pr_first = {}, read_only = {}, stops = [] } = preview;
  // 伝えない前の版のサーバーでは、どこから読むかを決めつけず、対象の URL だけを示す。
  const { local = [] } = preview;
  const broken = { ...definition.faults, ...preview.faults };
  const halted = context_fault !== undefined || stops.length > 0;
  const names = Object.keys(definition.targets).filter((name) => !Object.hasOwn(broken, name));
  const usable = names.map((name): TargetView => {
    const target = definition.targets[name];
    const { branch = '既定のブランチ', repository, source_paths: sources = [] } = target;
    const place = { repository, local: local.includes(name), branch, sources };
    const limit = lookup(read_only, name);
    if (limit) {
      const use = orchestrated ? '相談・調査だけ' : unusable;
      return { name, use: halted ? '' : use, reason: limit.message, place };
    }
    const change = {
      allowed: narrowed(target.allowed_paths ?? [], sources),
      environments: lookup(environments, name) ?? target.environments ?? [],
      pull: lookup(pr_first, name) ?? '',
    };
    const use = orchestrated ? '調査・開発' : '開発';
    return { name, use: halted ? '' : use, reason: '', place: { ...place, change } };
  });
  return [
    ...usable,
    ...Object.entries(broken).map(([name, { message }]) => ({ name, use: unusable, reason: message })),
  ];
}
