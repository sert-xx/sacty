import { ApiError } from '@/lib/api';
import { read, say, type Text, text } from '@/lib/locale';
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

const kindNames: Record<OutputKind, Text> = {
  research: text('調査', 'Research'),
  epic: text('エピック案', 'Epic draft'),
  'research-epic': text('調査とエピック案', 'Research and epic draft'),
  page: text('利用者向けの下書き', 'User-facing draft'),
  inspect: text('点検', 'Inspection'),
  plan: text('開発の提案', 'Development plan'),
  trial: text('試作', 'Prototype'),
};

export const kindName = (kind: OutputKind): string => read(lookup(kindNames, kind) ?? text('成果', 'Result'));

/** 英語の件数。日本語の「3 件」に当たる語を、単数と複数で使い分ける。 */
export const amount = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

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
  if (latest.withdrawn) return { kind: 'blocked', reason: read(STOPPED_PAGES) };
  if (detail.source_warning) return { kind: 'blocked', reason: read(UNCHECKED_SOURCES) };
  const { project } = task.input;
  const configured = lookup(catalog.projects, project);
  const entry = registration(catalog, project);
  if (task.definition || entry) {
    if (
      !task.definition ||
      !entry ||
      (detail.page_registration ?? task.definition.url) !== entry.url ||
      entry.fault
    )
      return { kind: 'blocked', reason: read(MISSING_PROJECT) };
    const targets = (task.page_targets ?? []).filter((name) => entry.pages?.includes(name));
    if (!targets.length) return { kind: 'blocked', reason: read(GIT_PAGES) };
    return { kind: 'ready', targets };
  }
  if (!configured) return { kind: 'blocked', reason: read(MISSING_PROJECT) };
  const targets = configured.pages;
  if (!targets.length) return { kind: 'blocked', reason: read(NO_PAGES) };
  return { kind: 'ready', targets };
}

const STOPPED_PAGES = text(
  '成果の引き継ぎを停止しているため、反映できません。',
  'This draft cannot be published because sharing of the result is stopped.',
);
const UNCHECKED_SOURCES = text(
  '参照元の確認が必要なため、反映できません。',
  'This draft cannot be published because its sources need checking.',
);
const GIT_PAGES = text(
  'この依頼で使える反映先がありません。sacty.project.yaml の pages と運用設定の git_access.features を確認してください。Git に反映先を追加した後は、新しい依頼で選べます。本文は「成果」で読めます。',
  'No page destination is available for this task. Check pages in sacty.project.yaml and git_access.features in the operator settings. Start a new task to use destinations added to Git later. The draft is available under Result.',
);
const MISSING_PROJECT = text(
  'このプロジェクトが今の設定にないため、反映できません。本文は「成果」で読めます。',
  'This draft cannot be published because the project is not in the current settings. You can read the text under “Result”.',
);
const NO_PAGES = text(
  'このプロジェクトの公開先が設定にないため、反映できません。使うには、運用者が公開先を設定します。本文は「成果」で読めます。',
  'This draft cannot be published because the project has no destination in the settings. To use publishing, an operator must configure one. You can read the text under “Result”.',
);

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
    return say(
      '知識の名前は、英数字で始まる63文字以内の英数字・ハイフン・下線・ピリオドにしてください。',
      'Use up to 63 letters, digits, hyphens, underscores, or periods for the knowledge name, starting with a letter or digit.',
    );
  }
  if (decision && (!draft.when.trim() || !draft.rule.trim())) {
    return say('使う場面と決めたことを入力してください。', 'Enter when it applies and what was decided.');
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

const feedbackNames: Record<FeedbackMode, Text> = {
  watch: text('再発を追跡', 'Track recurrence'),
  withdraw: text('参考利用を停止', 'Stop using as reference'),
  reject: text('この版を不採用', 'Reject this version'),
  clear: text('追記を解除', 'Clear note'),
};

export const feedbackName = (mode: FeedbackMode): string =>
  read(lookup(feedbackNames, mode) ?? text('追記', 'Note'));

/** 以前に採用した問題を引き継ぐ範囲。pull は、PR の自動修正で採用した問題だけを表す。 */
export type CarriedScope = boolean | 'pull';

/** PR の自動修正で採用した問題は、修正の引き継ぎが無効な依頼でも引き継ぐ。 */
export function carriedScope(task: Pick<Task, 'carry_corrections' | 'pr_repairs'>): CarriedScope {
  if (task.carry_corrections) return true;
  return task.pr_repairs?.length ? 'pull' : false;
}

/** 文を続けて並べる。英語では、文の間に空白が要る。 */
const sentences = (...parts: string[]): string => parts.filter(Boolean).join(say('', ' '));

const capitalized = (sentence: string): string => sentence.charAt(0).toUpperCase() + sentence.slice(1);

/** 不採用の後に、直してほしいことを書く場所。発行した版では、先に書くよう勧める。 */
function rejectionAdvice(path: CorrectionPath | undefined): string {
  const kept = say('理由は担当に渡りません。', 'The reason is not passed to the agents.');
  const order = say(
    '踏まえてほしいことは「修正を依頼」に書いてください。',
    'Write anything they should take into account in “Request changes”.',
  );
  const pull = say(
    '発行した版を不採用にすると、再開するまで同じ PR を直せません。直したいときは、不採用にせず「修正を依頼」に書いてください。',
    'rejecting an issued version means the same PR cannot be fixed until sharing is resumed. If you want it fixed, do not reject it; write what you need in “Request changes”.',
  );
  switch (path) {
    case 'task':
      return sentences(kept, order);
    case 'pull':
      return sentences(kept, capitalized(pull));
    case 'none':
      return sentences(
        kept,
        say(
          'この依頼では、もう修正を反映できません。踏まえてほしいことは新しい依頼に書いてください。',
          'This task can no longer apply changes. Write anything to take into account in a new task.',
        ),
      );
    case undefined:
      return sentences(kept, order, say(`PR 方式で${pull}`, `In the PR workflow, ${pull}`));
  }
}

/** carries は引き継ぐ範囲、path は誤りを直せる場所。別の依頼の記録では分からないため undefined になる。 */
export function feedbackHelp(
  mode: FeedbackMode,
  carries: CarriedScope | undefined,
  path?: CorrectionPath,
): string {
  const carried = (effect: string) => {
    if (carries === undefined) {
      return say(
        `修正の引き継ぎか PR の自動修正を使った依頼では、${effect}`,
        `For tasks that carry corrections forward or use automatic PR fixes, ${effect}`,
      );
    }
    if (carries === 'pull') {
      return say(
        `PR の自動修正で採用した問題では、${effect}`,
        `For issues accepted by automatic PR fixes, ${effect}`,
      );
    }
    return carries ? capitalized(effect) : '';
  };
  switch (mode) {
    case 'watch':
      return say(
        '同じプロジェクトで同じ検証出力が再び出た時に知らせます。理由やログの本文は渡しません。',
        'You will be told when the same check output appears again in the same project. The reason and the log text are not passed on.',
      );
    case 'withdraw':
      return say(
        'この失敗の追跡とログの参考利用を止めます。対応する試作があれば引き継ぎも止め、停止中は同じ差分に戻す修正も止まります。使うときは、追記を解除してから「成果の引き継ぎ」で再開してください。必須の検証と当時の結果は残ります。',
        'Stops tracking this failure and using its log as reference. If there is a matching prototype, its sharing stops too, and while it is stopped, changes that return to the same diff are also stopped. To use it again, clear the note and then resume it under “Result sharing”. Required checks and the original outcome remain.',
      );
    case 'reject':
      return sentences(
        say(
          '条件と差分が同じ試作すべての引き継ぎと、新たな納品を停止します。今の版なら承認も取り消し、解除しても戻しません。公開済みの PR や当時の判定は変えません。',
          'Stops sharing and new delivery of every prototype with the same conditions and diff. If this is the current version, its approval is also revoked, and clearing the note does not restore it. Published PRs and the original decision are not changed.',
        ),
        rejectionAdvice(path),
        carried(
          say(
            'この判断までの撤回も無効になります。',
            'withdrawals of accepted issues made up to this decision also become void.',
          ),
        ),
      );
    case 'clear':
      return sentences(
        say(
          '追記の履歴は残ります。不採用や参考利用の停止を解除しても、試作の引き継ぎは停止したままです。使うときは「成果の引き継ぎ」で再開してください。',
          'The history of notes remains. Clearing a rejection or a stop on reference use leaves sharing of the prototype stopped. To use it, resume it under “Result sharing”.',
        ),
        path === 'pull'
          ? say(
              '発行した版の引き継ぎが止まっている間は、同じ PR を直せません。',
              'While sharing of the issued version is stopped, the same PR cannot be fixed.',
            )
          : '',
        carried(
          say(
            '不採用で無効になった撤回は、その後の判断で答えが出ていなければ有効に戻ります。',
            'withdrawals voided by the rejection take effect again unless a later decision has settled them.',
          ),
        ),
      );
  }
}

export function recordLabels(entry: Recollection): string {
  const latest = entry.notes?.at(-1)?.mode;
  return [
    entry.ref,
    entry.past && say('過去の版', 'Earlier version'),
    entry.truncated && say('記録時に一部省略', 'Partly omitted when recorded'),
    entry.excerpt && say('抜粋', 'Excerpt'),
    entry.match && say('過去の失敗と一致', 'Matches a past failure'),
    latest && feedbackName(latest),
  ]
    .filter(Boolean)
    .join(' · ');
}

const unselected = (candidate: string | undefined): string =>
  candidate
    ? say(`未選択（仮の候補: ${candidate}）`, `Not selected (provisional candidate: ${candidate})`)
    : say('未選択', 'Not selected');

/** 選ぶ前の記録には先頭の候補の値が入る。値は変えずに、決まった環境や規約と見分けられるようにする。 */
export function recordFacts(journal: Journal, entry: Recollection): [string, string][] {
  const choosing = journal.provisional?.includes('environment');
  const provisional = journal.provisional?.includes('context');
  const place = choosing ? [journal.backend] : [journal.backend, journal.environment];
  const rows: [string, string | undefined][] = [
    [say('基準版', 'Base version'), journal.base],
    [say('実行先', 'Backend'), place.filter(Boolean).join(' · ')],
    [say('作業環境', 'Environment'), choosing ? unselected(journal.environment) : undefined],
    [
      say('イメージ', 'Image'),
      entry.command && (entry.image || say('この記録には未保存', 'Not saved in this record')),
    ],
    [say('設定の識別値', 'Settings identifier'), entry.pin_digest],
    [say('失敗の識別値', 'Failure identifier'), entry.diagnostic],
    [
      provisional ? say('仮の規約', 'Provisional rules') : say('規約', 'Rules'),
      `${journal.context} · ${journal.context_digest}`,
    ],
  ];
  for (const { name, commit } of journal.context_versions ?? []) {
    const label = provisional
      ? say(`仮の規約の層 ${name}`, `Provisional rule layer ${name}`)
      : say(`規約の層 ${name}`, `Rule layer ${name}`);
    rows.push([label, commit]);
  }
  rows.push(
    [say('候補', 'Candidate'), entry.digest],
    [say('検証', 'Check'), entry.command && JSON.stringify(entry.command)],
  );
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

/** 画面が書いた案内での失敗。表示中に言語を替えても読めるよう、文ではなく文の作り方を持つ。 */
export class NoticeError extends Error {
  readonly describe: () => string;

  constructor(describe: () => string, options?: ErrorOptions) {
    super(describe(), options);
    this.name = 'NoticeError';
    this.describe = describe;
  }
}

/** サーバーが返した理由は、書き換えずにそのまま示す。 */
export function messageOf(error: unknown): string {
  if (error instanceof NoticeError) return error.describe();
  if (error instanceof ApiError && error.text) return read(error.text);
  return error instanceof Error && error.message
    ? error.message
    : say('操作に失敗しました。状態を確認してください。', 'The operation failed. Check the current status.');
}

/** 表示中の失敗。文に直すのは描画のときにする。 */
export interface Failure {
  cause: unknown;
}

export const failureText = (failure: Failure | null): string => (failure ? messageOf(failure.cause) : '');
