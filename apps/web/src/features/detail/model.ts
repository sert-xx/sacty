import { ACTION_LABELS } from '@/features/actions/labels';
import { lookup } from '@/lib/lookup';
import { publishUnconfirmed } from '@/lib/publication';
import type { Report } from '@/lib/types';
import {
  BEHAVIOR_STATES,
  EARLIER_USES,
  LENSES,
  nameOf,
  OBSERVERS,
  OUTPUT_KINDS,
  STAGES,
  STATES,
  type Tone,
  TRENDS,
  SAMPLES,
  USES,
  VERDICTS,
} from './labels';
import type {
  AnswerView,
  BehaviorView,
  CheckView,
  CitationView,
  CreatorView,
  DecisionRecordView,
  DetailView,
  EventView,
  JudgmentView,
  List,
  OutputView,
  ReportsView,
  ResponseView,
  SampleView,
  TaskView,
} from './types';

export type TabId = 'overview' | 'diff' | 'evidence' | 'history' | 'resources';
export type Fact = readonly [name: string, value: string];
export interface Status {
  label: string;
  tone: Tone;
}

export const list = <T>(value: List<T>): readonly T[] => value ?? [];
export const short = (value: string | undefined): string => (value ?? '').slice(0, 8);
export const managed = (t: TaskView): boolean => Boolean(t.agent_names?.decide);
export const consulting = (t: TaskView): boolean => t.stage === 'respond' || Boolean(t.inspecting);
export const running = (t: TaskView): boolean =>
  ['queued', 'running', 'cleaning', 'stopping', 'publishing'].includes(t.state);

export function stamp(time: number): string {
  return new Date(time).toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export const editionOf = (ref: string): string => ref.split('@')[1] ?? '';
export const refLabel = (ref: string): string => `${short(ref)} · r${editionOf(ref)}`;

// サーバーが返す URL でも、開いてよい形だけをリンクにする。
export function githubLink(url: string | undefined): string | null {
  const allowed = /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/(?:issues|pull)\/[0-9]+$/i;
  return url && allowed.test(url) ? url : null;
}

// 表示名は重なることがあるので、ログインした本人にだけ、変わらない識別子の先頭を添える。
export const creatorLabel = (creator: CreatorView | undefined): string => {
  const name = creator?.name || creator?.id;
  if (!name) return '作成者の記録なし';
  return creator?.source === 'oidc' ? `作成者 ${name}（${short(creator.id)}）` : `作成者 ${name}`;
};

// 名前が同じでも同じ人とは限らないので、作成者と同じかどうかは識別子だけで決める。
export function issueAuthorLabel({
  created_by: creator,
  issue_author: author,
}: Pick<TaskView, 'created_by' | 'issue_author'>): string | null {
  if (!author?.name) return null;
  if (creator?.source === author.source && creator.id === author.id) return null;
  return `Issue の著者 ${author.name}`;
}

export function taskStatus(t: TaskView): Status {
  const latest = list(t.outputs).at(-1);
  if (['ready', 'approved'].includes(t.state) && latest?.kind === 'trial' && latest.withdrawn)
    return { label: '納品停止中', tone: 'hold' };
  if (publishUnconfirmed(t)) return { label: '公開の結果が未確認', tone: 'attention' };
  return lookup(STATES, t.state) ?? { label: t.state, tone: 'idle' };
}

export interface Tab {
  id: TabId;
  label: string;
  count?: number;
  disabled?: boolean;
}

export function tabsFor(view: DetailView): Tab[] {
  const { task: t } = view;
  const tail: Tab[] = [
    { id: 'history', label: '履歴' },
    { id: 'resources', label: '関連情報' },
  ];
  if (consulting(t)) return [{ id: 'overview', label: view.artifact ? '成果' : '概要' }, ...tail];
  return [
    { id: 'overview', label: '概要' },
    {
      id: 'diff',
      label: '変更差分',
      count: t.candidate ? list(t.candidate.paths).length : undefined,
      disabled: !t.candidate,
    },
    { id: 'evidence', label: managed(t) ? '検証・判断' : '検証・レビュー' },
    ...tail,
  ];
}

export interface Step {
  id: string;
  label: string;
  status: 'done' | 'current' | 'todo';
  state: string;
}

export function pipeline(t: TaskView): Step[] {
  const order = ['implement', 'verify', ...(managed(t) ? ['observe', 'decide'] : ['review']), 'receive'];
  if (t.stage === 'replan') order.unshift('replan');
  if (t.brief || t.stage === 'plan') order.unshift('plan');
  if (t.stage === 'choose') order.unshift('choose');
  const receiving = ['ready', 'approved', 'publishing', 'published'].includes(t.state);
  const finished = ['approved', 'published'].includes(t.state);
  const current = receiving ? order.length - 1 : order.indexOf(t.stage);
  return order.map((id, index) => {
    const status = index < current || finished ? 'done' : index === current ? 'current' : 'todo';
    return {
      id,
      label: nameOf(STAGES, id, id),
      status,
      state: status === 'done' ? '完了' : status === 'todo' ? '未着手' : taskStatus(t).label,
    };
  });
}

export interface Notice {
  title: string;
  body: string;
  evidence?: string;
}

export function attention(view: DetailView): Notice | null {
  const { task: t, judgment: j } = view;
  if (t.state === 'blocked' && t.active)
    return {
      title: '実行環境の終了を確認できません',
      body:
        list(view.history).at(-1)?.detail ||
        '接続先を確認して、片付けを再開してください。処理済みの工程は繰り返しません。',
    };
  if (publishUnconfirmed(t))
    return {
      title: 'GitHub に公開できたかを確認できません',
      body: [
        '公開が届いている可能性があるため、作り直さずに照合します。',
        `対象は承認済みの差分 ${short(t.candidate?.digest)} だけです。`,
        '一致するドラフト PR があればそれを使い、なければ同じ差分から作成します。',
        view.actions.includes('reconcile')
          ? `接続と権限を確認してから「${ACTION_LABELS.reconcile}」を選んでください。`
          : '',
      ].join(''),
    };
  if (!t.problem || running(t)) return null;
  const { code, message } = t.problem;
  const halted = ['unchanged', 'rework_limit'].includes(code);
  if (code === 'planning_question') return { title: '確認したいこと', body: message };
  if (code === 'needs_check')
    return {
      title: '検証の追加が必要です',
      body: [j?.action, message].filter(Boolean).join(' '),
      evidence: '判断の根拠を見る',
    };
  if (code === 'unsure')
    return j
      ? { title: '確認したいこと', body: j.action, evidence: '判断の根拠を見る' }
      : { title: '判断が必要です', body: message, evidence: '保留した観点を見る' };
  if (halted && j?.verdict === 'change')
    return {
      title: '修正が必要です',
      body: `${j.action} ${message}`,
      evidence: '判断の根拠を見る',
    };
  if (code === 'rework_limit' && t.merge)
    return { title: '分担した変更が競合しました', body: t.repair || message };
  const affected = [...new Set(list(view.decision?.blockers).map((f) => f.criterion))].sort((a, b) => a - b);
  if (halted && affected.length)
    return {
      title: `条件 ${affected.join('、')} に修正が必要です`,
      body: message,
      evidence: '根拠を見る',
    };
  if (halted && list(t.checks).some((check) => check.exit !== 0))
    return { title: '検証に失敗しました', body: message, evidence: '検証ログを見る' };
  return { title: '次の操作を確認してください', body: message };
}

export interface FollowUp {
  asked?: EventView;
  reply?: EventView;
}

// 版ができた後の直近の修正依頼と、それに対する実装担当の返答。
export function latestRequest(view: DetailView): FollowUp {
  const events = list(view.history);
  const kept = view.task.candidate?.kept;
  const first = events.find((e) => e.kind === 'candidate')?.revision;
  if (first === undefined) return {};
  const asked = events.findLast((e) => e.kind === 'revise' && e.revision > first);
  if (!asked) return {};
  const reply = events.findLast(
    (e) =>
      e.revision > asked.revision &&
      (e.kind === 'needs_check' ? e.revision === kept : ['candidate', 'revise_unchanged'].includes(e.kind)),
  );
  return { asked, reply };
}

export function followUpFacts(view: DetailView, { asked, reply }: FollowUp): Fact[] {
  if (!asked) return [];
  const { task: t, revised } = view;
  const question = managed(t)
    ? Object.values(t.answers ?? {}).find((a) => a.revision === asked.revision && a.question !== '修正指示')
        ?.question
    : undefined;
  const rows: Fact[] = [
    ['指摘時の質問', question ?? ''],
    ['最新の指摘', `r${asked.revision}　${asked.detail}`],
    ['今回の返答', reply?.detail || '採用した返答はまだありません。下の報告と検証は依頼時の版のものです。'],
    ['確認範囲', revised?.summary ?? ''],
    ['変わったファイル', list(revised?.changed).join('、')],
    ['外れたファイル', list(revised?.dropped).join('、')],
    // 返答がない間、残っている判定は依頼前の版のもの。
    ['AI の判断', nameOf(VERDICTS, reply ? view.decision?.verdict : 'pending', '未判定')],
  ];
  return rows.filter(([, value]) => value !== '');
}

export function answerRows(t: TaskView): { label: string; answer: AnswerView }[] {
  return Object.entries(t.answers ?? {})
    .sort(([, a], [, b]) => (a.revision ?? 0) - (b.revision ?? 0))
    .map(([name, answer]) => ({
      label:
        (name === 'plan'
          ? '提案の承認時'
          : name.startsWith('direction-')
            ? '補足・修正指示'
            : nameOf(LENSES, name, '判断への回答')) + (answer.revision ? ` · r${answer.revision}` : ''),
      answer,
    }));
}

export function checkStatus(t: TaskView): Status & { text: string } {
  const checks = list(t.checks);
  const failed = checks.filter((check) => check.exit !== 0).length;
  const first = checks[0];
  if (!first) return { label: '未実施', tone: 'idle', text: '検証はまだ実行していません' };
  const text = checks.length === 1 ? list(first.command).join(' ') : `${checks.length} 件のコマンドを実行`;
  if (failed)
    return {
      label: '失敗',
      tone: 'attention',
      text: checks.length === 1 ? text : `${checks.length} 件中 ${failed} 件が失敗`,
    };
  return t.candidate && t.checked === t.candidate.digest
    ? { label: '成功', tone: 'good', text }
    : { label: '未確定', tone: 'hold', text: '今の差分に対する結果か確認できません' };
}

export function testFiles(check: CheckView): string {
  if (check.exit !== 0) return '';
  const passed = check.test_selection?.count ?? 0;
  const skipped = check.test_selection?.skipped ?? 0;
  const totals = passed + skipped > 0 ? `テストファイル 合格 ${passed} スキップ ${skipped}` : '';
  return totals && passed === list(check.test_selection?.files).length
    ? totals
    : [totals, 'この出力からテストファイルの一覧は比較できません。'].filter(Boolean).join('\n');
}

// 検査対象や操作の比較も reports に入るため、必須の観点だけを数える。
export function observations(t: TaskView): { received: number; total: number } {
  const lenses = Object.keys(OBSERVERS);
  return { received: lenses.filter((lens) => t.reports?.[lens]).length, total: lenses.length };
}

export function judgmentWait(t: TaskView): string {
  if (t.measuring) return '操作の比較後に判断します';
  const received = Object.keys(t.reports ?? {}).length;
  if (t.stage === 'verify' && (received > 0 || [t.active, ...list(t.peers)].some((a) => a?.verify_id)))
    return 'コードの観測と機械検証を進めています。判定は検証後です';
  if (t.stage === 'observe') return '同じ版の観測を待っています';
  if (t.stage === 'decide') return '報告を照合しています';
  return '検証の成功後に観測します';
}

function totals(rows: readonly ResponseView[], names: Readonly<Record<string, string>>): string {
  return Object.entries(names)
    .map(([use, name]) => ({ name, count: rows.filter((r) => r.use === use).length }))
    .filter(({ count }) => count > 0)
    .map(({ name, count }) => `${name} ${count} 件`)
    .join('、');
}

export function findingSummary(j: JudgmentView | undefined, wait: string): string {
  if (!j) return wait;
  const answered = list(j.responses).filter((r) => r.ref !== 'comparison-1' || r.use !== 'dismiss');
  const earlier = answered.filter((r) => r.ref.startsWith('earlier-'));
  const current = answered.filter((r) => !r.ref.startsWith('earlier-'));
  const findings = current.length
    ? totals(current, USES)
    : list(j.corrections).length
      ? '統括が修正点を発見'
      : '指摘なし';
  return earlier.length ? `${findings}。以前の問題　${totals(earlier, EARLIER_USES)}` : findings;
}

export interface SignalRow extends Status {
  ref: string;
  fact: string;
  place: string;
  details: readonly Fact[];
  settled: boolean;
}
export interface ReportGroup {
  lens: string;
  label: string;
  received: boolean;
  summary: string;
  rows: readonly SignalRow[];
}

const USE_TONES: Readonly<Record<ResponseView['use'], Tone>> = {
  fix: 'attention',
  ask: 'hold',
  keep: 'good',
  dismiss: 'idle',
};
const REPORTS: Readonly<Record<Report['lens'], string>> = {
  ...OBSERVERS,
  verification: '検査対象の比較',
  comparison: '操作の比較',
  earlier: '以前の問題の再確認',
};

// 報告は判定ではない。採否は、その報告に対する統括の回答だけから示す。
export function reportGroups(
  reports: ReportsView | null | undefined,
  judgment: JudgmentView | undefined,
  current: boolean,
): ReportGroup[] {
  const replies = new Map(list(judgment?.responses).map((r) => [r.ref, r]));
  return Object.entries(REPORTS).flatMap(([lens, label]) => {
    const report = reports?.[lens];
    // 現在の操作の比較は専用の欄に出す。
    if ((!report && !Object.hasOwn(OBSERVERS, lens)) || (current && lens === 'comparison')) return [];
    const earlier = lens === 'earlier';
    const rows = Object.entries(report?.signals ?? {}).map(([ref, signal]): SignalRow => {
      const reply = replies.get(ref);
      const dismissed = reply?.use === 'dismiss';
      const place = earlier
        ? `${signal.file.replace(/^decision-/, '判断 ')} の修正 ${signal.line}`
        : signal.file
          ? `${signal.file}:${signal.line}`
          : '';
      const details: Fact[] = [
        [earlier ? '必要だった結果' : '影響', signal.impact],
        [earlier ? '当時の記録' : '未確認', signal.uncertainty],
        ['判断の理由', reply?.reason ?? ''],
      ];
      return {
        ref,
        fact: signal.fact,
        place,
        details: details.filter(([, value]) => value),
        label:
          lens === 'comparison' && dismissed
            ? '追加修正なし'
            : nameOf(earlier ? EARLIER_USES : USES, reply?.use, '未判断'),
        tone: earlier && dismissed ? 'withdrawn' : (lookup(USE_TONES, reply?.use) ?? 'idle'),
        // 撤回した問題は人の確認が要るため、解消と判断したものとは分けて開いておく。
        settled: earlier ? reply?.use === 'keep' : dismissed,
      };
    });
    return [
      {
        lens,
        label,
        received: Boolean(report),
        summary: report?.summary ?? '観測を待っています',
        rows,
      },
    ];
  });
}

export function behaviorStatus(b: BehaviorView): Status {
  return lookup(BEHAVIOR_STATES, b.status) ?? { label: '未完了', tone: 'idle' };
}
export const conclusive = (b: BehaviorView): boolean => b.status === 'same' || b.status === 'different';

export function sampleText(sample: SampleView | undefined): string {
  if (!sample) return '未測定';
  return sample.status === 'ok' ? (sample.value ?? '') : nameOf(SAMPLES, sample.status, '不明');
}

export function currentOperation(view: DetailView): (Status & { text: string }) | null {
  const { measuring, behavior } = view.task;
  if (measuring)
    return {
      label: '未完了',
      tone: 'idle',
      text: !measuring.input
        ? '比較する操作を検討中です'
        : measuring.before
          ? '候補の結果を確認中です'
          : '原版の結果を確認中です',
    };
  const current = list(behavior).find((b) => b.id === view.current_behavior_id);
  if (!current) return null;
  const reason = list(view.judgment?.responses).find((r) => r.ref === 'comparison-1')?.reason;
  return {
    ...behaviorStatus(current),
    text: [nameOf(TRENDS, current.trend), reason || current.summary].filter(Boolean).join('。'),
  };
}

// 番号は保存順。記録の参照 decision-N と一致させる。
export function pastDecisions(view: DetailView): { number: number; record: DecisionRecordView }[] {
  const past = list(view.task.decisions).map((record, index) => ({ number: index + 1, record }));
  if (view.judgment) past.pop();
  return past.reverse();
}

export function outputRows(t: TaskView): { output: OutputView; kind: string; latest: boolean }[] {
  const outputs = list(t.outputs);
  return outputs
    .map((output, index) => ({
      output,
      kind: nameOf(OUTPUT_KINDS, output.kind, '成果'),
      latest: index === outputs.length - 1,
    }))
    .reverse();
}

// 根拠の @1 は、記録された対応表を優先し、ない旧記録だけ参照順で引く。
export function citedRef(
  source: { cited?: Readonly<Record<string, string>>; from?: List<string> },
  citation: CitationView,
): string | undefined {
  if (citation.ref) return citation.ref;
  if (!/^@\d+$/.test(citation.source)) return undefined;
  return source.cited?.[citation.source] || list(source.from)[Number(citation.source.slice(1)) - 1];
}
