// プロジェクトの概要で使う、画面に依存しない処理。通信はしない。
// 示せるのは今の設定だけで、許可と接続はサーバーが受付と書き込みの前に改めて確かめる。
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { initialProject, projectNames } from '@/lib/projects';
import { recipientNames } from '@/lib/recipients';
import type { Catalog, CatalogProject, CatalogRecipient, ProjectPreview } from '@/lib/types';
import { counted, joined } from './model';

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

/**
 * 作業環境を使う依頼では、そのイメージが実行先のものに代わる。基本のイメージも動き得るのは、作業環境のない
 * プロジェクトと、実行先で使える候補が複数あり、その中から統括の AI が選ぶ構成だけ。
 */
export function projectDemo(
  { backends, orchestrator }: Pick<Catalog, 'backends' | 'orchestrator'>,
  { backends: names, environments, runs = {} }: Pick<CatalogProject, 'backends' | 'environments' | 'runs'>,
): Demo {
  const images = names.flatMap((name) => {
    const backend = lookup(backends, name);
    // 伝えない前の版のサーバーでは、許可された候補をすべて使えるものとして数える。
    const known = lookup(runs, name)?.environments;
    const usable = known ? environments.filter((item) => Object.hasOwn(known, item)) : environments;
    const used = usable.map((item) => Boolean(backend?.demo_environments?.includes(item)));
    const based = !environments.length || (Boolean(orchestrator) && usable.length > 1);
    return based ? [...used, Boolean(backend?.demo)] : used;
  });
  if (!images.includes(true)) return 'none';
  return images.includes(false) ? 'some' : 'all';
}

/**
 * 登録したプロジェクトの基本の作業環境は、実際の AI を使うことがある。デモ応答だけとは断定しない。
 * 統括がなければ、基本の作業環境を使う相談も、候補から AI が選ぶ工程もないので、数えない。
 */
export function previewDemo(
  { backends, orchestrator }: Pick<Catalog, 'backends' | 'orchestrator'>,
  preview: ProjectPreview,
): Demo {
  const { base_environment: base, targets } = preview.definition;
  const based = Boolean(orchestrator);
  const used = [
    ...(based ? [base] : []),
    ...Object.values(targets).flatMap(({ environments = [] }) => environments),
    ...Object.values(preview.environments ?? {}).flat(),
  ];
  const possible = Object.values(backends).some(
    ({ demo, demo_environments: simulated = [] }) =>
      (based && demo) || used.some((name) => simulated.includes(name)),
  );
  return possible ? 'some' : 'none';
}

/** 新しい依頼を受け取り得る AI。分からないときに、送らないとは書かない。 */
export function receiverNote(recipients: readonly CatalogRecipient[] | undefined, demo: Demo): string {
  if (demo === 'all')
    return say(
      'AI には送りません。デモ応答だけを返します。',
      'Nothing is sent to an AI. Only demo responses are returned.',
    );
  if (!recipients)
    return say(
      '画面からは確認できません。運用者に確かめてください。',
      'This cannot be confirmed here. Check with your operator.',
    );
  if (!recipients.length)
    return say(
      '送信先はありません。AI の接続がないか、デモ応答だけの設定です。',
      'There are no recipients. Either no AI is connected, or only demo responses are configured.',
    );
  const names = recipientNames(recipients);
  if (recipients.length === 1) return names;
  return say(
    `${names}。先頭から使い、使えない工程は残りへ自動で引き継ぐことがあります。`,
    `${names}. Sacty starts with the first one. Stages it cannot handle may be passed to the others automatically.`,
  );
}

/** 渡す内容を示すか。分からないときは、渡り得るものとして示す。 */
export const maySend = (recipients: readonly CatalogRecipient[] | undefined, demo: Demo): boolean =>
  demo !== 'all' && recipients?.length !== 0;

/**
 * drafting は、PR を自動で作る設定か。作るかは受付時に決まる作業環境で変わるので、どちらとも言い切らない。
 * 自動で作らない設定では、作ることがあると読めないよう、PR に触れない。
 */
export function demoNote(drafting: boolean): string {
  const pull = drafting
    ? say(
        'デモ応答になり得る依頼では、PR を自動で作らないことがあります。',
        ' For tasks that may use demo responses, a PR may not be created automatically.',
      )
    : '';
  return say(
    `デモ応答で動く工程は AI に送りません。${pull}`,
    `Stages that run on demo responses send nothing to an AI.${pull}`,
  );
}

/** 差分を承認する前に、GitHub へ書き込む宛先。 */
export const draftNote = (repository: string): string =>
  say(
    `検証と内部の判断に合格した変更を、承認の前に ${repository} のドラフト PR にします。承認は GitHub でのマージです。`,
    `Changes that pass the checks and internal decision become a draft PR in ${repository} before approval. Merging on GitHub is the approval.`,
  );

/** 接続先があるだけでは、PR を自動で作るとは書かない。 */
export function pullNote({ github, pr_first }: Pick<CatalogProject, 'github' | 'pr_first'>): string {
  if (!github)
    return say(
      '変更の PR は作りません。承認した変更は、パッチで受け取ります。',
      'No PR is created for changes. You receive approved changes as a patch.',
    );
  return pr_first
    ? draftNote(github)
    : say(
        `接続先は ${github} ですが、今の設定では自動で作りません。`,
        `Connected to ${github}, but PRs are not created automatically with the current settings.`,
      );
}

/** 手元の Git を読むときの、取得元の名前。 */
export const localPlace = (): string => say('サービス側のローカル Git', 'Local Git on the server');

/** コードを読む場所。GitHub に接続していても、手元の Git を読む設定では GitHub から読むとは書かない。 */
export function sourcePlace({ branch, github, source }: CatalogProject): string {
  const place = source === 'github' ? say(`GitHub の ${github}`, `${github} on GitHub`) : localPlace();
  return branch ? `${place} · ${branch}` : place;
}

/** 設定に直接書いたプロジェクトに頼めること。 */
export function projectUse({ backends, source }: CatalogProject, orchestrated: boolean): string {
  if (!backends.length)
    return say(
      '使える実行先がないため、今は依頼できません。',
      'No backend is available, so tasks cannot be submitted right now.',
    );
  if (source === 'notes')
    return say(
      '調査・企画・下書き。コードは読まず、変更もしません。',
      'Research, planning, and drafts. Code is neither read nor changed.',
    );
  return orchestrated
    ? say('調査・企画・下書きと、コードの変更', 'Research, planning, drafts, and code changes')
    : say('コードの変更', 'Code changes');
}

export function limitNote({ max_files, max_lines }: CatalogProject): string {
  const limits = [
    ...(max_files ? [say(`${max_files} ファイル`, counted(max_files, 'file'))] : []),
    ...(max_lines
      ? [say(`追加と削除の合計 ${max_lines} 行`, `${counted(max_lines, 'line')} added and deleted in total`)]
      : []),
  ];
  return joined(limits);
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

/** Git で登録したプロジェクトの作業対象。定義の順に並べ、使えないものを最後に置く。 */
export function targetViews(preview: ProjectPreview, orchestrated: boolean): TargetView[] {
  const { context_fault, definition, environments = {}, pr_first = {}, read_only = {}, stops = [] } = preview;
  // 伝えない前の版のサーバーでは、どこから読むかを決めつけず、対象の URL だけを示す。
  const { local = [] } = preview;
  const broken = { ...definition.faults, ...preview.faults };
  const halted = context_fault !== undefined || stops.length > 0;
  const unusable = say('今は使えません', 'Currently unavailable');
  const names = Object.keys(definition.targets).filter((name) => !Object.hasOwn(broken, name));
  const usable = names.map((name): TargetView => {
    const target = definition.targets[name];
    const { branch = say('既定のブランチ', 'default branch'), repository, source_paths: sources = [] } = target;
    const place = { repository, local: local.includes(name), branch, sources };
    const limit = lookup(read_only, name);
    if (limit) {
      const use = orchestrated ? say('相談・調査だけ', 'Consultation and research only') : unusable;
      return { name, use: halted ? '' : use, reason: limit.message, place };
    }
    const change = {
      allowed: narrowed(target.allowed_paths ?? [], sources),
      environments: lookup(environments, name) ?? target.environments ?? [],
      pull: lookup(pr_first, name) ?? '',
    };
    const use = orchestrated ? say('調査・開発', 'Research and development') : say('開発', 'Development');
    return { name, use: halted ? '' : use, reason: '', place: { ...place, change } };
  });
  return [
    ...usable,
    ...Object.entries(broken).map(([name, { message }]) => ({ name, use: unusable, reason: message })),
  ];
}
