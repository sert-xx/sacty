// 規約の確認と編集で使う、画面に依存しない処理。通信と保存は行わない。
import { registration } from '@/lib/projects';
import type {
  Catalog,
  CatalogProject,
  ContextChange,
  ContextEditInput,
  ContextFiles,
  ContextItem,
  ContextLayer,
  ContextMaterial,
  ContextVersion,
  Stage,
  StageMaterial,
} from '@/lib/types';

export type { ContextChange, ContextItem, ContextLayer, ContextMaterial, ContextVersion };

export type Rule = StageMaterial['rules'][number];
export type GitDocument = ContextFiles['documents'][number];
export type ContextEdit = Omit<ContextEditInput, 'issue' | 'preview'>;

export interface EditorData {
  layers: ContextLayer[];
  documents: GitDocument[];
}

// カタログのうち、この画面が読む項目だけを表す。
export type ProjectEntry = Pick<CatalogProject, 'contexts' | 'source' | 'branch' | 'github'>;
export type ContextCatalog = Pick<Catalog, 'context' | 'orchestrator' | 'git_profiles' | 'registered'> & {
  projects: Record<string, ProjectEntry>;
};

export interface StageView {
  stage: Stage;
  label: string;
  rules: Rule[];
  skills: [string, ContextItem][];
  knowledge: [string, ContextItem][];
  references: string[];
}

export function shortId(value: string, length = 8): string {
  return value.slice(0, length);
}

const stageNames: Partial<Record<Stage, string>> = {
  plan: '要件・設計',
  implement: '実装',
  review: 'レビュー',
  decide: '総合判断',
  respond: '相談',
};

export function stageLabel(stage: Stage, orchestrated: boolean): string {
  if (stage === 'review' && orchestrated) return '観測';
  return stageNames[stage] ?? stage;
}

// 総合判断と相談の工程は、統括の担当が設定されているときだけ使われる。
export function stageViews(view: ContextMaterial, orchestrated: boolean): StageView[] {
  const order: Stage[] = ['plan', 'implement', 'review'];
  if (orchestrated) order.push('decide', 'respond');
  return order.flatMap((stage) => {
    const material = view.stages?.[stage];
    if (!material) return [];
    const { mcp = [], services = [], environments = [] } = material.references ?? {};
    return [
      {
        stage,
        label: stageLabel(stage, orchestrated),
        rules: material.rules ?? [],
        skills: sortedEntries(material.skills),
        knowledge: sortedEntries(material.knowledge),
        references: [...mcp, ...services, ...environments],
      },
    ];
  });
}

function sortedEntries(items: Record<string, ContextItem> | undefined): [string, ContextItem][] {
  return Object.entries(items ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// 「層の名前/decisions/プロジェクト/名前.md」だけを、プロジェクトの決定として扱う。
export function decisionProject(source: string): string {
  const parts = source.split('/');
  return parts.length === 4 && parts[1] === 'decisions' ? parts[2] : '';
}

// Git で登録したプロジェクトの規約は 1 つだけで、登録名で読む。登録に不備があれば読めない。
export function contextNames(catalog: ContextCatalog, project: string): string[] {
  const registered = registration(catalog, project);
  if (registered) return registered.fault ? [] : [project];
  return catalog.projects[project]?.contexts ?? [];
}

// 既定の規約が選べないプロジェクトでは、先頭の規約を選ぶ。
export function initialContext(catalog: ContextCatalog, project: string, current = ''): string {
  const names = contextNames(catalog, project);
  if (names.includes(current)) return current;
  if (names.includes(catalog.context)) return catalog.context;
  return names[0] ?? '';
}

export function fileNames(document: GitDocument | undefined): string[] {
  return Object.keys(document?.files ?? {}).sort();
}

export type WriteMode = 'readonly' | 'direct' | 'pull_request';

// 未知の書き込み方法は、編集できないものとして扱う。
export function writeMode(layer: { write?: string } | undefined): WriteMode {
  return layer?.write === 'direct' || layer?.write === 'pull_request' ? layer.write : 'readonly';
}

export function originalText(document: GitDocument | undefined, file: string): string {
  const files = document?.files ?? {};
  return Object.hasOwn(files, file) ? files[file] : '';
}

// 詳しい検証はサーバーが行う。ここでは送る前に分かる誤りだけを返す。
export function draftProblem(
  document: GitDocument | undefined,
  file: string,
  text: string,
  creating: boolean,
): string {
  if (!file) return 'ファイルのパスを入力してください。';
  if (creating && fileNames(document).includes(file))
    return '同じパスのファイルがあります。一覧から選んで編集してください。';
  if (!text.trim()) return '本文を入力してください。';
  if (!creating && originalText(document, file) === text) return '本文に変更がありません。';
  return '';
}

// サーバーの応答でも、GitHub の PR かコミットと確認できない URL はリンクにしない。
export function savedUrl(url = ''): string {
  const target = /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/(pull\/[0-9]+|commit\/[a-f0-9]{40})$/i;
  return target.test(url) ? url : '';
}

/** 同じ確認を再送すると、前に作った PR が返る。今作ったものと区別する。空文字列なら、今の保存の結果。 */
export function earlierPull({ policy, pull }: Pick<ContextChange, 'policy' | 'pull'>): string {
  if (policy !== 'pull_request') return '';
  if (pull === 'merged')
    return 'この変更の PR は、すでにマージされています。マージ後の新しい依頼から反映されます。';
  if (pull === 'closed')
    return 'この変更の PR は、マージされずに閉じられています。規約は変わっていません。再開するには、GitHub で PR を開き直してください。';
  return '';
}

export interface DiffLine {
  kind: 'add' | 'remove' | 'hunk' | 'plain';
  text: string;
}

// ファイル見出しの +++ と --- は、追加や削除の行として数えない。
export function diffLines(diff: string): DiffLine[] {
  let inHunk = false;
  return diff
    .replace(/\n$/, '')
    .split('\n')
    .map((text): DiffLine => {
      if (text.startsWith('diff --git ')) inHunk = false;
      if (text.startsWith('@@')) {
        inHunk = true;
        return { kind: 'hunk', text };
      }
      if (inHunk && text.startsWith('+')) return { kind: 'add', text };
      if (inHunk && text.startsWith('-')) return { kind: 'remove', text };
      return { kind: 'plain', text };
    });
}
