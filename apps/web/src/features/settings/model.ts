// プロジェクト設定の表示で使う、画面に依存しない処理。通信と保存は行わない。
import { githubName } from '@/features/create/registered';
import { lookup } from '@/lib/lookup';
import type {
  Catalog,
  DefinitionFile,
  DefinitionNames,
  ImpactKind,
  ProjectChange,
  ProjectSettings,
  ProposalState,
  SettingsImpact,
} from '@/lib/types';

export const fileNames = {
  project: 'sacty.project.yaml',
  repositories: 'repositories.yaml',
} satisfies DefinitionNames;

export const definitionFiles: readonly DefinitionFile[] = ['project', 'repositories'];

export const fileHints: Record<DefinitionFile, string> = {
  project: '表示名、規約の場所、基本の作業環境を決めます。',
  repositories: '作業対象のリポジトリ、変更してよい範囲、選ぶ検証を決めます。',
};

export type SettingsCatalog = Pick<Catalog, 'manage' | 'registered'>;

export function registeredNames({ registered }: SettingsCatalog): string[] {
  return Object.keys(registered ?? {}).sort();
}

/** 選んだプロジェクトが登録したものでなければ、1 件だけの登録のほかは、人に選んでもらう。 */
export function chosenProject(catalog: SettingsCatalog, picked: string): string {
  const names = registeredNames(catalog);
  if (names.includes(picked)) return picked;
  return names.length === 1 ? names[0] : '';
}

/** 原文。ファイルがないときと、原文を表示できないときは空文字列。 */
export function originalText(settings: ProjectSettings | null, file: DefinitionFile): string {
  return settings?.files[file] ?? '';
}

/** 入力欄は改行を LF にそろえる。元が CRLF のファイルで、触れていない行まで変更にしない。 */
export function keepLineEnds(original: string, text: string): string {
  const windows = original.includes('\r\n') && !/(^|[^\r])\n/.test(original);
  return windows ? text.replace(/\r?\n/g, '\r\n') : text;
}

/** 入力欄に渡す値。欄が読み替えた後の値とそろえないと、入力のたびにカーソルが末尾へ動く。 */
export const fieldText = (text: string): string => text.replaceAll('\r\n', '\n');

interface Label {
  label: string;
  meaning: string;
}

const proposalLabels: Record<ProposalState, Label> = {
  open: {
    label: '提案中',
    meaning: 'まだ使われません。マージされるまで、新しい依頼は今の設定を使います。',
  },
  outdated: {
    label: '見直しが必要',
    meaning: '提案した後に、今の設定が変わりました。PR を見直すか、最新の設定から提案し直してください。',
  },
  applied: {
    label: '反映済み',
    meaning: 'マージされ、新しい依頼はこの設定を使います。受付済みの依頼は、受付時の設定のままです。',
  },
  differs: {
    label: 'マージ後に変更あり',
    meaning: 'マージされましたが、今の設定はこの提案と違う内容です。',
  },
  closed: {
    label: '閉じられた提案',
    meaning:
      'マージされずに閉じられたため、設定は変わっていません。もう一度提案するには、理由を変えて差分を確認し直してください。',
  },
};

export function proposalLabel(state: string): Label {
  return (
    lookup(proposalLabels, state) ?? {
      label: '状態を確認できません',
      meaning: 'PR を開いて、今の状態を確かめてください。',
    }
  );
}

const impactLabels: Record<ImpactKind, string> = {
  loosened: '制限や検証が弱まる',
  lost: '使えなくなる',
  gained: '使えるようになる',
  changed: '内容が変わる',
};

const needLabels = { operator: '運用者の対応が必要', editor: 'プロジェクトの編集者の対応が必要' };

export const impactLabel = ({ kind }: SettingsImpact): string => lookup(impactLabels, kind) ?? '変わる';

export const needLabel = ({ needs }: SettingsImpact): string =>
  needs === undefined ? '' : (lookup(needLabels, needs) ?? '有効にする前に対応が必要');

/** 設定の Git にある PR だけをリンクにする。ほかの Git の PR を、この設定の提案として開かせない。 */
export function pullLink(url: string, destination: string): { url: string; label: string } | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)$/.exec(url);
  if (!match || match[1].toLowerCase() !== githubName(destination)) return null;
  return { url, label: `PR #${match[2]}` };
}

export interface Download {
  name: string;
  text: string;
}

/** 受け取れる内容。差分を隠したときは、サーバーが見せてよいとした変更後の全文だけにする。 */
export function downloads(project: string, { concealed, diff }: ProjectChange): Download[] {
  if (diff !== undefined) return [{ name: `${project}-settings.patch`, text: diff }];
  return definitionFiles.flatMap((file) => {
    const text = concealed?.files[file];
    return text === undefined ? [] : [{ name: fileNames[file], text }];
  });
}

/** 年をまたいで版を選ぶので、年も示す。 */
export function dateOf(time: number): string {
  return new Date(time).toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' });
}
