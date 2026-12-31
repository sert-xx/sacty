import { lookup } from '@/lib/lookup';
import { registration } from '@/lib/projects';
import type { CorrectionPath } from '@/lib/publication';
import type {
  Artifact,
  Catalog,
  Citation,
  ContextLayer,
  Detail,
  FeedbackMode,
  Journal,
  KnowledgePreview,
  Output,
  OutputKind,
  Recollection,
  SourceChange,
  Task,
} from '@/lib/types';
import type { ProposalDraft, ProposalSource } from './types';

const kindNames: Record<OutputKind, string> = {
  research: '調査',
  epic: 'エピック案',
  'research-epic': '調査とエピック案',
  page: '利用者向けの下書き',
  inspect: '点検',
  plan: '開発の提案',
  trial: '試作',
};

export const kindName = (kind: OutputKind): string => lookup(kindNames, kind) ?? '成果';

export function splitRef(ref: string): { task: string; revision: string } {
  const at = ref.indexOf('@');
  return at < 0 ? { task: ref, revision: '' } : { task: ref.slice(0, at), revision: ref.slice(at + 1) };
}

export function refLabel(ref: string): string {
  const { task, revision } = splitRef(ref);
  return task.slice(0, 8) + (revision ? ` · r${revision}` : '');
}

export function sources(task: Task): string[] {
  return task.input.from ?? [];
}

/** 停止した成果や、参照元を照合できない依頼の成果は次の依頼に渡さない。 */
export function canReuse(output: Output, detail: Detail, catalog: Catalog): boolean {
  return Boolean(catalog.orchestrator) && !output.withdrawn && !detail.source_warning;
}

/** 選んだ版だけを差し替える。間接の出典は固定したまま、新版を直接の参照に加える。 */
export function editionRefs(from: string[], change: SourceChange): string[] | null {
  const comparable = change.status === 'compared' || change.status === 'internal';
  if (!comparable || from.includes(change.latest)) return null;
  const refs = from.map((ref) => (ref === change.ref ? change.latest : ref));
  return change.ancestor ? [...refs, change.latest] : refs;
}

export function sharingLocked(task: Task): boolean {
  return Boolean(task.page_pending) || task.state === 'publishing';
}

export type PageState =
  | { kind: 'hidden' }
  | { kind: 'receipts' }
  | { kind: 'pending' }
  | { kind: 'blocked'; reason: string }
  | { kind: 'ready'; targets: string[] };

export function pageState(detail: Detail, catalog: Catalog): PageState {
  const { task } = detail;
  if (task.page_pending) return { kind: 'pending' };
  const latest = task.outputs?.at(-1);
  if (task.state !== 'delivered' || latest?.kind !== 'page') {
    return { kind: task.page_results?.length ? 'receipts' : 'hidden' };
  }
  if (latest.withdrawn) {
    return { kind: 'blocked', reason: '成果の引き継ぎを停止しているため、反映できません。' };
  }
  if (detail.source_warning) {
    return { kind: 'blocked', reason: '参照元の確認が必要なため、反映できません。' };
  }
  const { project } = task.input;
  const configured = lookup(catalog.projects, project);
  // 登録を足しても使えるようにならないものを、登録の不足に見せない。
  if (!configured) {
    const unsupported = task.definition || registration(catalog, project);
    return { kind: 'blocked', reason: unsupported ? UNSUPPORTED_PAGES : MISSING_PROJECT };
  }
  const targets = configured.pages;
  if (!targets.length) return { kind: 'blocked', reason: NO_PAGES };
  return { kind: 'ready', targets };
}

const UNSUPPORTED_PAGES =
  'Git で登録したプロジェクトの下書きは、この画面からの反映に対応していません。本文は「成果」で読めます。';
const MISSING_PROJECT = 'このプロジェクトが今の設定にないため、反映できません。本文は「成果」で読めます。';
const NO_PAGES =
  'このプロジェクトの公開先が設定にないため、反映できません。使うには、運用者が公開先を設定します。本文は「成果」で読めます。';

export function canProposeStudy(detail: Detail, catalog: Catalog): boolean {
  const { task } = detail;
  const latest = task.outputs?.at(-1);
  return Boolean(
    task.study &&
    catalog.manage &&
    task.state === 'delivered' &&
    latest &&
    !latest.withdrawn &&
    !detail.source_warning &&
    task.context_versions?.some((version) => version.github),
  );
}

export function studySource(task: Task): ProposalSource {
  return {
    task: task.id,
    revision: task.revision,
    project: task.input.project,
    context: task.input.context,
    versions: task.context_versions ?? [],
  };
}

export function decisionSource(journal: Journal, ref: string): ProposalSource | null {
  if (!journal.decision_text) return null;
  return {
    task: journal.id,
    revision: journal.revision,
    project: journal.project,
    context: journal.context,
    versions: journal.context_versions ?? [],
    decision: { ref, original: journal.decision_text },
  };
}

/** 受付時に固定した層と、いまの設定が一致する場合だけ提案先にする。 */
export function proposalLayers(layers: ContextLayer[], source: ProposalSource): ContextLayer[] {
  const decision = Boolean(source.decision);
  return layers.filter(
    (layer) =>
      layer.github &&
      layer.write === 'pull_request' &&
      (!decision || layer.decisions) &&
      source.versions.some(
        (version) =>
          version.name === layer.name &&
          version.github === layer.github &&
          version.ref === layer.ref &&
          version.directory === layer.directory &&
          (!decision || (version.decisions && version.stage === layer.stage)),
      ),
  );
}

export const emptyDraft: ProposalDraft = { layer: '', name: '', when: '', rule: '' };

export function draftKey(source: ProposalSource): string {
  return `${source.task} ${source.decision?.ref ?? ''}`;
}

export function draftProblem(draft: ProposalDraft, decision: boolean): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(draft.name.trim())) {
    return '知識の名前は、英数字で始まる63文字以内の英数字・ハイフン・下線・ピリオドにしてください。';
  }
  if (decision && (!draft.when.trim() || !draft.rule.trim())) {
    return '使う場面と決めたことを入力してください。';
  }
  return '';
}

/** 決定の本文だけを先に読めるよう、最初の差分位置の行までを省く。全文は別に示す。 */
export function visibleDiff(preview: Pick<KnowledgePreview, 'diff'>, decision: boolean): string {
  const hunk = decision ? preview.diff.indexOf('\n@@ ') : -1;
  if (hunk < 0) return preview.diff;
  const end = preview.diff.indexOf('\n', hunk + 1);
  return end < 0 ? preview.diff : preview.diff.slice(end + 1);
}

export function githubLink(url: string | undefined): string | null {
  const known = /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/(issues|pull)\/[0-9]+$/i;
  return url && known.test(url) ? url : null;
}

export function pageLink(url: string): string | null {
  const known =
    /^https:\/\/(www\.notion\.so\/[a-f0-9]{32}|[a-z0-9-]+\.atlassian\.net\/wiki\/pages\/viewpage\.action\?pageId=\d+)$/;
  return known.test(url) ? url : null;
}

const feedbackNames: Record<FeedbackMode, string> = {
  watch: '再発を追跡',
  withdraw: '参考利用を停止',
  reject: 'この版を不採用',
  clear: '追記を解除',
};

export const feedbackName = (mode: FeedbackMode): string => lookup(feedbackNames, mode) ?? '追記';

/** 以前に採用した問題を引き継ぐ範囲。pull は、PR の自動修正で採用した問題だけを表す。 */
export type CarriedScope = boolean | 'pull';

/** PR の自動修正で採用した問題は、修正の引き継ぎが無効な依頼でも引き継ぐ。 */
export function carriedScope(task: Pick<Task, 'carry_corrections' | 'pr_repairs'>): CarriedScope {
  if (task.carry_corrections) return true;
  return task.pr_repairs?.length ? 'pull' : false;
}

/** 不採用の後に、直してほしいことを書く場所。発行した版では、先に書くよう勧める。 */
function rejectionAdvice(path: CorrectionPath | undefined): string {
  const kept = '理由は担当に渡りません。';
  const order = '踏まえてほしいことは「修正を依頼」に書いてください。';
  const pull =
    '発行した版を不採用にすると、再開するまで同じ PR を直せません。直したいときは、不採用にせず「修正を依頼」に書いてください。';
  switch (path) {
    case 'task':
      return kept + order;
    case 'pull':
      return kept + pull;
    case 'none':
      return `${kept}この依頼では、もう修正を反映できません。踏まえてほしいことは新しい依頼に書いてください。`;
    case undefined:
      return `${kept}${order}PR 方式で${pull}`;
  }
}

/** carries は引き継ぐ範囲、path は誤りを直せる場所。別の依頼の記録では分からないため undefined になる。 */
export function feedbackHelp(
  mode: FeedbackMode,
  carries: CarriedScope | undefined,
  path?: CorrectionPath,
): string {
  const carried = (text: string) => {
    if (carries === undefined) return `修正の引き継ぎか PR の自動修正を使った依頼では、${text}`;
    if (carries === 'pull') return `PR の自動修正で採用した問題では、${text}`;
    return carries ? text : '';
  };
  switch (mode) {
    case 'watch':
      return '同じプロジェクトで同じ検証出力が再び出た時に知らせます。理由やログの本文は渡しません。';
    case 'withdraw':
      return 'この失敗の追跡とログの参考利用を止めます。対応する試作があれば引き継ぎも止め、停止中は同じ差分に戻す修正も止まります。使うときは、追記を解除してから「成果の引き継ぎ」で再開してください。必須の検証と当時の結果は残ります。';
    case 'reject':
      return (
        '条件と差分が同じ試作すべての引き継ぎと、新たな納品を停止します。今の版なら承認も取り消し、解除しても戻しません。公開済みの PR や当時の判定は変えません。' +
        rejectionAdvice(path) +
        carried('この判断までの撤回も無効になります。')
      );
    case 'clear':
      return (
        '追記の履歴は残ります。不採用や参考利用の停止を解除しても、試作の引き継ぎは停止したままです。使うときは「成果の引き継ぎ」で再開してください。' +
        (path === 'pull' ? '発行した版の引き継ぎが止まっている間は、同じ PR を直せません。' : '') +
        carried('不採用で無効になった撤回は、その後の判断で答えが出ていなければ有効に戻ります。')
      );
  }
}

export function recordLabels(entry: Recollection): string {
  const latest = entry.notes?.at(-1)?.mode;
  return [
    entry.ref,
    entry.past && '過去の版',
    entry.truncated && '記録時に一部省略',
    entry.excerpt && '抜粋',
    entry.match && '過去の失敗と一致',
    latest && feedbackName(latest),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function recordFacts(journal: Journal, entry: Recollection): [string, string][] {
  const rows: [string, string | undefined][] = [
    ['基準版', journal.base],
    ['実行先', [journal.backend, journal.environment].filter(Boolean).join(' · ')],
    ['イメージ', entry.command && (entry.image || 'この記録には未保存')],
    ['設定の識別値', entry.pin_digest],
    ['失敗の識別値', entry.diagnostic],
    ['規約', `${journal.context} · ${journal.context_digest}`],
  ];
  for (const version of journal.context_versions ?? []) {
    rows.push([`規約の層 ${version.name}`, version.commit]);
  }
  rows.push(['候補', entry.digest], ['検証', entry.command && JSON.stringify(entry.command)]);
  return rows.filter((row): row is [string, string] => Boolean(row[1]));
}

export function citationRef(artifact: Artifact, citation: Citation): string | undefined {
  if (!citation.source.startsWith('@')) return undefined;
  return artifact.cited?.[citation.source] ?? artifact.from?.[Number(citation.source.slice(1)) - 1];
}

export function hasRelations({ task }: Detail): boolean {
  return Boolean(
    sources(task).length ||
    task.outputs?.length ||
    task.study ||
    task.knowledge_prs?.length ||
    task.page_pending ||
    task.page_results?.length,
  );
}

function statusOf(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('status' in error)) return 0;
  return typeof error.status === 'number' ? error.status : 0;
}

export const isConflict = (error: unknown): boolean => statusOf(error) === 409;
export const isUnauthorized = (error: unknown): boolean => statusOf(error) === 401;
export const isForbidden = (error: unknown): boolean => statusOf(error) === 403;

/** 有効な応答が届かず、書き込みの成否を画面では判断できない失敗。 */
export function isUncertain(error: unknown): boolean {
  const status = statusOf(error);
  return status === 0 || status >= 500;
}

export function messageOf(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '操作に失敗しました。状態を確認してください。';
}
