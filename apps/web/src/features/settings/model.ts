// プロジェクト設定の表示で使う、画面に依存しない処理。通信と保存は行わない。
import { githubName } from '@/features/create/registered';
import { locale, read, say, text, type Text } from '@/lib/locale';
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

/** 読むたびに、今の言語で返す。 */
export const fileHints: Readonly<Record<DefinitionFile, string>> = {
  get project() {
    return say(
      '表示名、規約の場所、基本の作業環境を決めます。',
      'Sets the display name, where the project rules are, and the default environment.',
    );
  },
  get repositories() {
    return say(
      '作業対象のリポジトリ、変更してよい範囲、選ぶ検証を決めます。',
      'Sets the repositories to work on, what may be changed, and which checks to run.',
    );
  },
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

/** 案内の文をつなぐ。英語では文の間を空ける。空の文は除く。 */
export const sentences = (...parts: readonly string[]): string => parts.filter(Boolean).join(say('', ' '));

/** 画面に残す案内の文をつなぐ。言語を替えても読めるよう、対訳のまま返す。 */
export function joinedText(...parts: readonly (Text | '')[]): Text {
  const kept = parts.filter((part): part is Text => part !== '');
  return text(kept.map(({ ja }) => ja).join(''), kept.map(({ en }) => en).join(' '));
}

interface Label {
  label: string;
  meaning: string;
}

type LabelText = Record<keyof Label, Text>;

const proposalLabels: Record<ProposalState, LabelText> = {
  open: {
    label: text('提案中', 'Proposed'),
    meaning: text(
      'まだ使われません。マージされるまで、新しい依頼は今の設定を使います。',
      'Not in use yet. New tasks use the current settings until the PR is merged.',
    ),
  },
  outdated: {
    label: text('見直しが必要', 'Needs review'),
    meaning: text(
      '提案した後に、今の設定が変わりました。PR を見直すか、最新の設定から提案し直してください。',
      'The current settings changed after this was proposed. Review the PR, or propose again from the latest settings.',
    ),
  },
  applied: {
    label: text('反映済み', 'Applied'),
    meaning: text(
      'マージされ、新しい依頼はこの設定を使います。受付済みの依頼は、受付時の設定のままです。',
      'Merged. New tasks use these settings. Tasks already accepted keep the settings they started with.',
    ),
  },
  differs: {
    label: text('マージ後に変更あり', 'Changed after merge'),
    meaning: text(
      'マージされましたが、今の設定はこの提案と違う内容です。',
      'Merged, but the current settings differ from this proposal.',
    ),
  },
  closed: {
    label: text('閉じられた提案', 'Closed without merging'),
    meaning: text(
      'マージされずに閉じられたため、設定は変わっていません。もう一度提案するには、理由を変えて差分を確認し直してください。',
      'Closed without merging, so the settings have not changed. To propose again, change the reason and review the diff again.',
    ),
  },
};

const unknownProposal: LabelText = {
  label: text('状態を確認できません', 'Status unknown'),
  meaning: text('PR を開いて、今の状態を確かめてください。', 'Open the PR to check its current status.'),
};

export function proposalLabel(state: string): Label {
  const { label, meaning } = lookup(proposalLabels, state) ?? unknownProposal;
  return { label: read(label), meaning: read(meaning) };
}

const impactLabels: Record<ImpactKind, Text> = {
  loosened: text('制限や検証が弱まる', 'Weaker limits or checks'),
  lost: text('使えなくなる', 'No longer available'),
  gained: text('使えるようになる', 'Becomes available'),
  changed: text('内容が変わる', 'Content changes'),
};

const needLabels: Record<NonNullable<SettingsImpact['needs']>, Text> = {
  operator: text('運用者の対応が必要', 'Operator action needed'),
  editor: text('プロジェクトの編集者の対応が必要', 'Project editor action needed'),
};

export const impactLabel = ({ kind }: SettingsImpact): string =>
  read(lookup(impactLabels, kind) ?? text('変わる', 'Changes'));

export const needLabel = ({ needs }: SettingsImpact): string =>
  needs === undefined
    ? ''
    : read(
        lookup(needLabels, needs) ?? text('有効にする前に対応が必要', 'Action needed before this takes effect'),
      );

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

/** 年をまたいで版を選ぶので、年も示す。英語では、月と日を取り違えないように月を名前で書く。 */
export function dateOf(time: number): string {
  const english = locale() === 'en';
  return new Date(time).toLocaleDateString(english ? 'en-US' : 'ja-JP', {
    year: 'numeric',
    month: english ? 'short' : 'numeric',
    day: 'numeric',
  });
}
