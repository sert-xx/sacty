import { trialWithdrawn } from '@/features/actions/available';
import { amount, sentences } from '@/features/actions/labels';
import { locale, say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { shownName } from '@/lib/people';
import { approvesOnPull, publishUnconfirmed, pullPhase, reviewsPull } from '@/lib/publication';
import type { Report } from '@/lib/types';
import {
  BEHAVIOR_STATES,
  EARLIER_USES,
  LENSES,
  nameOf,
  OBSERVERS,
  OUTPUT_KINDS,
  PULL_STATES,
  SELECTIONS,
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
  ExchangeView,
  JudgmentView,
  List,
  OutputView,
  PreparationView,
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
/** 作業環境と変更前の検証だけを確かめる依頼。実装から先の工程を持たない。 */
export const preparing = (t: TaskView): boolean => t.input.mode === 'prepare';
export const running = (t: TaskView): boolean =>
  ['queued', 'running', 'cleaning', 'stopping', 'publishing'].includes(t.state);

/** 名前やパスを並べる。 */
export const joined = (values: readonly string[]): string => values.join(say('、', ', '));

// 文のつなぎ方は、操作の画面と同じものを使う。
export { sentences };

export function stamp(time: number): string {
  const english = locale() === 'en';
  return new Date(time).toLocaleString(english ? 'en-US' : 'ja-JP', {
    month: english ? 'short' : 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

export const editionOf = (ref: string): string => ref.split('@')[1] ?? '';
export const refLabel = (ref: string): string => `${short(ref)} · r${editionOf(ref)}`;

// サーバーが返す URL でも、開いてよい形だけをリンクにする。
export function githubLink(url: string | undefined): string | null {
  // 末尾は、PR の中の投稿の場所だけを認める。
  const allowed =
    /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/(?:(?:issues|pull)\/[0-9]+|pull\/[0-9]+#(?:issuecomment-|pullrequestreview-|discussion_r)[0-9]+)$/i;
  return url && allowed.test(url) ? url : null;
}

// 表示名は重なることがあるので、ログインした本人にだけ、変わらない識別子の先頭を添える。
export function personName(person: CreatorView): string {
  const { id, source } = person;
  const shown = shownName(person) || id;
  return source === 'oidc' ? say(`${shown}（${short(id)}）`, `${shown} (${short(id)})`) : shown;
}

export function creatorLabel(creator: CreatorView | undefined): string {
  if (!creator?.name && !creator?.id) return say('作成者の記録なし', 'Creator not recorded');
  const name = personName(creator);
  return say(`作成者 ${name}`, `Created by ${name}`);
}

/** 履歴の出来事を操作した人。操作ではない出来事には付けず、記録がない操作を作成者で補わない。 */
export function operatorLabel({ by }: Pick<EventView, 'by'>): string | null {
  if (by === undefined) return null;
  if (by === null) return say('操作した人の記録なし', 'No record of who did this');
  const name = personName(by);
  return say(`操作した人 ${name}`, `Done by ${name}`);
}

export interface EventText {
  text: string;
  /** 実装担当の AI が書いた説明。システムの記録と分けて示す。 */
  report?: string;
}

// 差分を変えない返答の記録には、保存した時点の予定も入っている。
// 確認が済んだ後に読むと、これから判断をやり直すように見えるため、画面では予定を除く。
// サーバーが保存した文と照合するので、画面の言語で変えない。
const UNCHANGED: Readonly<Record<string, RegExp>> = {
  revise_unchanged:
    /^(差分は同じです。)記録済みの検証結果を使い、AI の判断をやり直します。実装担当の説明「([\s\S]*)」$/,
  amend_unchanged: /^(差分は同じです。)訂正後の条件で確認します。([\s\S]*)$/,
};

/** 出来事を後から読むための文。保存した記録は変えない。決まった形でない文は、そのまま返す。 */
export function eventText({ detail, kind }: Pick<EventView, 'detail' | 'kind'>): EventText {
  const unchanged = lookup(UNCHANGED, kind)?.exec(detail);
  if (unchanged) return { text: unchanged[1], report: unchanged[2] };
  const names = ['review', 'unsure'].includes(kind) ? LENSES : OBSERVERS;
  return { text: detail.replace(/^[a-z]+(?= · )/, (lens) => nameOf(names, lens, lens)) };
}

// 名前が同じでも同じ人とは限らないので、作成者と同じかどうかは識別子だけで決める。
export function issueAuthorLabel({
  created_by: creator,
  issue_author: author,
}: Pick<TaskView, 'created_by' | 'issue_author'>): string | null {
  if (!author?.name) return null;
  if (creator?.source === author.source && creator.id === author.id) return null;
  return say(`Issue の著者 ${author.name}`, `Issue by ${author.name}`);
}

export function taskStatus(t: TaskView): Status {
  if (['ready', 'approved'].includes(t.state) && trialWithdrawn(t))
    return { label: say('納品停止中', 'Delivery stopped'), tone: 'hold' };
  const phase = pullPhase(t);
  // 確認待ちのままだと、止めた版のマージを促して見える。クローズやマージは、起きた事実を優先して示す。
  if (phase === 'open' && trialWithdrawn(t))
    return { label: say('引き継ぎ停止中', 'Sharing stopped'), tone: 'hold' };
  if (phase) return PULL_STATES[phase];
  if (reviewsPull(t) && ['queued', 'running'].includes(t.state))
    return { label: say('PR をレビュー中', 'Reviewing PR'), tone: 'active' };
  if (publishUnconfirmed(t))
    return { label: say('公開の結果が未確認', 'Publication unconfirmed'), tone: 'attention' };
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
    { id: 'history', label: say('履歴', 'History') },
    { id: 'resources', label: say('関連情報', 'Related information') },
  ];
  const overview = say('概要', 'Overview');
  if (consulting(t) || preparing(t))
    return [{ id: 'overview', label: view.artifact ? say('成果', 'Result') : overview }, ...tail];
  return [
    { id: 'overview', label: overview },
    {
      id: 'diff',
      label: say('変更差分', 'Diff'),
      count: t.candidate ? list(t.candidate.paths).length : undefined,
      disabled: !t.candidate,
    },
    {
      id: 'evidence',
      label: managed(t)
        ? say('検証・判断', 'Checks and decisions')
        : say('検証・レビュー', 'Checks and reviews'),
    },
    ...tail,
  ];
}

export interface Step {
  id: string;
  label: string;
  status: 'done' | 'current' | 'todo';
  state: string;
}

/** 準備だけの依頼で得たものと、行わないこと。 */
export function preparationNote({ environment }: TaskView): string {
  const baseline = environment?.baseline;
  const result = !baseline
    ? say('変更前の検証の結果は、まだありません。', 'There are no pre-change verification results yet.')
    : baseline.passed
      ? say(
          '作業環境を用意し、変更前の検証に合格しました。',
          'The environment is ready, and pre-change verification passed.',
        )
      : say(
          '作業環境を用意しました。変更前の検証には失敗があります。',
          'The environment is ready. Pre-change verification had failures.',
        );
  return sentences(
    result,
    say(
      'コードの実装と、変更後の検証や判断は、この依頼では行いません。',
      'This task does not implement code, and it does not verify or judge any changes.',
    ),
  );
}

/** 変更前の検証も、工程の値は変更後と同じ verify になる。実装を終えたように見せないために分ける。 */
const checkingBase = (t: TaskView): boolean =>
  t.stage === 'verify' && !t.candidate && Boolean(t.environment?.checking);

/** 開発の進み具合。準備だけの依頼と相談には、ここに並べる工程がない。 */
export function pipeline(t: TaskView): Step[] {
  const stage = checkingBase(t) ? 'baseline' : t.stage;
  // 相談の担当がいれば、作業環境を選んだ後は実装ではなく相談に進む。
  const order =
    stage === 'choose' && t.agent_names?.respond
      ? ['respond']
      : ['implement', 'verify', ...(managed(t) ? ['observe', 'decide'] : ['review']), 'receive'];
  if (stage === 'replan' || stage === 'baseline') order.unshift(stage);
  if (t.brief || stage === 'plan') order.unshift('plan');
  if (stage === 'choose') order.unshift('choose');
  // 発行した後のレビューも工程の値は発行前と同じなので、検証や判断をやり直しているように見せない。
  const receiving = ['ready', 'approved', 'publishing', 'published'].includes(t.state) || reviewsPull(t);
  const pull = approvesOnPull(t);
  // PR で承認する依頼は、PR を作っただけでは終わらない。
  const finished = pull ? pullPhase(t) === 'merged' : ['approved', 'published'].includes(t.state);
  const current = receiving ? order.length - 1 : order.indexOf(stage);
  return order.map((id, index) => {
    const status = index < current || finished ? 'done' : index === current ? 'current' : 'todo';
    return {
      id,
      label: pull && id === 'receive' ? say('PR で承認', 'Approve on the PR') : nameOf(STAGES, id, id),
      status,
      state:
        status === 'done'
          ? say('完了', 'Done')
          : status === 'todo'
            ? say('未着手', 'Not started')
            : taskStatus(t).label,
    };
  });
}

export interface Notice {
  title: string;
  body: string;
  evidence?: string;
  /** 人の回答を待つ質問。依頼の前提と、答えた後の進み先を近くに示す。 */
  question?: true;
}

/** 指摘した人。記録がなければ、作成者で補わない。 */
const askerName = ({ by }: EventView): string =>
  by ? personName(by) : by === null ? say('記録なし', 'Not recorded') : '';

/** 版に続けて、その時の文を示す。文は書いた人のまま変えない。 */
const atVersion = (revision: number, ...parts: readonly string[]): string =>
  [`r${revision}`, ...parts.filter(Boolean)].join(say('　', ' · '));

// 修正の依頼を保存するときに、サーバーが人の指示の前に付ける見出し。
// サーバーが保存した文と照合するので、画面の言語で変えない。
const REQUESTED = /^修正を依頼しました/;

/** サーバーが保存する修正の依頼の全文。記録との比較だけに使い、画面には requestParts の文を出す。 */
const savedRequest = (answer: string, files: readonly string[] = []): string =>
  `修正を依頼しました。${files.length ? `修正先　${files.join('、')}。` : ''}${answer}`;

/**
 * 指摘の記録から、サーバーの見出しを外し、絞った修正先と人の指示を分ける。
 * 指示は、別に保存した控えから組み立てた文が記録と完全に一致したときだけ、その控えで示す。
 * 一致しなければ、どこからが人の言葉か分からないので、保存した文のまま示す。
 */
function requestParts({ detail, kind }: EventView, t: TaskView | undefined): string[] {
  if (kind !== 'revise' || !REQUESTED.test(detail)) return [detail];
  const files = list(t?.revision_paths);
  for (const [name, { answer }] of Object.entries(t?.answers ?? {})) {
    if (!name.startsWith('direction-')) continue;
    if (detail === savedRequest(answer)) return [answer];
    if (files.length && detail === savedRequest(answer, files))
      return [say(`修正先　${joined(files)}`, `Files to change: ${joined(files)}`), answer];
  }
  return [say(detail, `Saved record: ${detail}`)];
}

/** 指摘した人を添えた指摘の文。 */
function requestText(request: EventView, t: TaskView | undefined): string {
  const asker = askerName(request);
  return atVersion(
    request.revision,
    asker && say(`指摘した人 ${asker}`, `Requested by: ${asker}`),
    ...requestParts(request, t),
  );
}

/**
 * 指摘と返答。どの記録を示すかはサーバーが CLI と共通の規則で選ぶので、画面では選び直さない。
 * 指摘した人は別の行に示す。指摘が 2 件並ぶときと、返答までを短くする brief では、指摘の文に添える。
 * t を渡すと、指摘の記録からサーバーの見出しを分ける。
 */
export function exchangeFacts(exchange: ExchangeView, unanswered: string, brief = false, t?: TaskView): Fact[] {
  const { asked, between, first, latest, origin } = exchange;
  const { text, report }: EventText = latest ? eventText(latest) : { text: unanswered };
  const rows: Fact[] = [];
  const newest = say('最新の指摘', 'Latest change request');
  if (origin)
    rows.push(
      [say('起点の指摘', 'Original change request'), requestText(origin, t)],
      [
        say('間の指摘', 'Requests in between'),
        between
          ? say(
              `${between} 件。履歴で読めます。`,
              `${amount(between, 'request')}. See History for the full text.`,
            )
          : '',
      ],
    );
  if (origin || brief) rows.push([newest, requestText(asked, t)]);
  else
    rows.push(
      [say('指摘した人', 'Requested by'), askerName(asked)],
      [newest, atVersion(asked.revision, ...requestParts(asked, t))],
    );
  if (first && latest) {
    const early = eventText(first);
    const at = first.revision;
    const words = sentences(early.text, quoted(early.report));
    rows.push(
      [
        say('最初の返答', 'First reply'),
        say(`r${at}（途中版での返答）　${words}`, `r${at} (reply on an interim version) · ${words}`),
      ],
      [say('最新の報告', 'Latest report'), atVersion(latest.revision, text)],
    );
  } else rows.push([say('今回の返答', 'Reply'), text]);
  return written([...rows, [say('実装担当の説明', 'Explanation from the implementing agent'), quoted(report)]]);
}

/** 担当や人の文を、画面の文と見分けられるように囲む。 */
const quoted = (value: string | undefined): string => (value ? say(`「${value}」`, `“${value}”`) : '');

/** 発言の記録を、確定した条件や採否と取り違えないための説明。 */
export function exchangeNote({ first, origin }: ExchangeView): string {
  return sentences(
    say(
      '指摘と返答は、その時の発言です。採否や確定した条件を示すものではありません。',
      'Requests and replies show what was said at the time. They do not show what was adopted or which criteria were settled.',
    ),
    origin
      ? say(
          '起点の指摘の修正が止まり、最新の指摘で続けました。変わったファイルは最新の指摘の後の分だけなので、起点の指摘は差分全体で確かめてください。',
          'Work on the original change request stopped and continued with the latest one. Changed files cover only what came after the latest request, so check the original request against the full diff.',
        )
      : '',
    first
      ? say(
          '最初の返答の後にも報告があります。今の版でも同じかは、差分で確かめてください。',
          'There are reports after the first reply. Check the diff to see whether the reply still holds for the current version.',
        )
      : '',
  );
}

const CHECKS_SINCE: Readonly<Record<string, string>> = {
  none: 'There are no verification results for the current version.',
  renewed: 'Verification ran after the request.',
  kept: 'Verification was not repeated, so the results are from before the request.',
};

/**
 * 直近の修正依頼の時の版と、今の版の違い。日本語では、サーバーの文をそのまま使う。
 * 英語でも、項目を返さない以前のサーバーや、知らない値では、注意を落とさないよう元の文を示す。
 */
export function revisedText(revised: NonNullable<DetailView['revised']>): string {
  const { changed, dropped, facts, summary } = revised;
  if (locale() !== 'en' || !facts) return summary;
  const { checks, comparison, restored, revision } = facts;
  const compared = lookup(
    {
      same: `The content is the same as in the version at change request r${revision}.`,
      different: `Compared with the version at change request r${revision}: ${amount(list(changed).length, 'file')} changed, ${amount(list(dropped).length, 'file')} no longer in the diff.`,
      unknown: `The version at change request r${revision} could not be confirmed, so the changes since then are unknown. Review the full diff.`,
    },
    comparison,
  );
  const verified = lookup(CHECKS_SINCE, checks);
  if (!compared || (checks && !verified)) return summary;
  return sentences(
    compared,
    restored !== undefined &&
      `The content is back to that of the version at an earlier change request (r${restored}). Check that the issue raised then does not remain.`,
    verified,
  );
}

// 質問がないときに付く見出し。「修正指示」は以前の記録に残っている。
// サーバーが保存した値と照合するので、画面の言語で変えない。
const HEADING = /^(修正の依頼|修正指示)$/;

export function followUpFacts(view: DetailView, brief = false): Fact[] {
  const { exchange, task: t, revised } = view;
  if (!exchange) return [];
  const { asked, latest } = exchange;
  const answers = managed(t) ? Object.values(t.answers ?? {}) : [];
  const given = answers.find((a) => a.revision === asked.revision && !HEADING.test(a.question));
  const unanswered = say(
    '採用した返答はまだありません。下の報告と検証は依頼時の版のものです。',
    'No reply has been accepted yet. The report and checks below are for the version at the time of the request.',
  );
  // 返答がない間、残っている判定は依頼前の版のもの。
  const verdict = latest ? view.decision?.verdict : 'pending';
  return written([
    [say('指摘時の質問', 'Question at that time'), given?.question ?? ''],
    ...exchangeFacts(exchange, unanswered, brief, t),
    [say('確認範囲', 'Scope to review'), revised ? revisedText(revised) : ''],
    [say('変わったファイル', 'Changed files'), joined(list(revised?.changed))],
    [say('外れたファイル', 'Files no longer changed'), joined(list(revised?.dropped))],
    [say('AI の判断', 'AI decision'), nameOf(VERDICTS, verdict, say('未判定', 'Not decided yet'))],
  ]);
}

export interface AnswerRow {
  label: string;
  answer: AnswerView;
}

const settlesUnmet = (name: string): boolean => name.startsWith('unmet-');
const atRevision = ({ revision }: AnswerView): string => (revision ? ` · r${revision}` : '');

function sortedAnswers(t: TaskView): [name: string, answer: AnswerView][] {
  return Object.entries(t.answers ?? {}).sort(([, a], [, b]) => (a.revision ?? 0) - (b.revision ?? 0));
}

/** 判断への回答と補足。未実施の作業への回答は問いが違うので、unmetAnswers に分ける。 */
export function answerRows(t: TaskView): AnswerRow[] {
  return sortedAnswers(t)
    .filter(([name]) => !settlesUnmet(name))
    .map(([name, answer]) => ({
      label:
        (name === 'plan'
          ? say('提案の承認時', 'When the plan was approved')
          : name.startsWith('direction-')
            ? say('補足・修正指示', 'Note or change request')
            : nameOf(LENSES, name, say('判断への回答', 'Answer to a decision'))) + atRevision(answer),
      answer,
    }));
}

/** 担当が実施できなかった作業に、人が答えた記録。古い順。 */
export function unmetAnswers(t: TaskView): AnswerRow[] {
  return sortedAnswers(t)
    .filter(([name]) => settlesUnmet(name))
    .map(([, answer], index) => ({
      label: say(`${index + 1} 回目`, `Answer ${index + 1}`) + atRevision(answer),
      answer,
    }));
}

export const written = (rows: Fact[]): Fact[] => rows.filter(([, value]) => value !== '');

/** 後から Git や設定が変わっても、この依頼が使い続ける版。記録がないものは、固定したと書かない。 */
export function fixedFacts(t: TaskView): Fact[] {
  const { base_image: image, definition } = t;
  if (!definition && !image) return [];
  const target = t.input.target
    ? `${t.input.target} · ${t.branch} · ${short(t.base)}`
    : say('作業先なし（コードを取得しません）', 'None (no code is fetched)');
  return written([
    [
      say('プロジェクトの定義', 'Project definition'),
      definition ? `${definition.url} · ${short(definition.commit)}` : '',
    ],
    [say('作業対象', 'Repository'), definition ? target : ''],
    [
      say('基本の作業環境', 'Base environment'),
      image?.reference ?? say('固定した記録はありません', 'No record of a fixed image'),
    ],
  ]);
}

/**
 * 記録にある作業環境。候補から選ぶ段階では、名前に先頭の候補が、イメージに選ぶ工程を動かすものが仮に入る。
 * どちらも選んだ結果ではないので空にし、決まった環境に見せない。選べずに止まった後も同じ。
 */
export function environmentOf({ environment, stage }: TaskView): PreparationView | undefined {
  if (!environment || stage !== 'choose') return environment;
  return { ...environment, name: '', image: '', method: undefined, chosen_by_orchestrator: undefined };
}

/**
 * 規約がまだ仮のものか。直接登録のプロジェクトでは、規約も作業環境と一緒に選ぶ。
 * Git で登録したプロジェクトの規約は 1 つで、選ぶ段階でも受付時に固定したものになる。
 */
export const provisionalRules = ({ definition, stage }: TaskView): boolean => stage === 'choose' && !definition;

export const provisionalRulesNote = (): string =>
  say(
    '規約は、作業環境と一緒に決まります。決まるまでは、先頭の候補の規約を示します。',
    'The rules are settled together with the environment. Until then, the rules of the first candidate are shown.',
  );

export function selectionMethod({ chosen_by_orchestrator: chosen, method }: PreparationView): string {
  return nameOf(SELECTIONS, method ?? (chosen ? 'agent' : undefined));
}

/** 候補を比べたときに分かっていたこと。選ばなかった理由と、不明なまま残した点を分ける。 */
export function selectionFacts({ name, survey }: PreparationView): Fact[] {
  const needs = list(survey?.needs).map(({ source, tool, version }) => {
    const need = [tool, version].filter(Boolean).join(' ');
    return say(`${need}（${source}）`, `${need} (${source})`);
  });
  return written([
    [say('候補', 'Candidates'), name ? '' : joined(list(survey?.candidates))],
    [say('必要な道具', 'Required tools'), needs.join('\n')],
    ...Object.entries(survey?.missing ?? {}).map(([key, why]): Fact => [
      say(`${key} を外した理由`, `Why ${key} was excluded`),
      why.join('\n'),
    ]),
    ...Object.entries(survey?.unknown ?? {}).map(([key, why]): Fact => [
      say(`${key} の不明点`, `Unknown about ${key}`),
      why.join('\n'),
    ]),
  ]);
}

export function checkStatus(t: TaskView): Status & { text: string } {
  const checks = list(t.checks);
  const total = checks.length;
  const failed = checks.filter((check) => check.exit !== 0).length;
  const first = checks[0];
  if (!first)
    return {
      label: say('未実施', 'Not run'),
      tone: 'idle',
      text: say('検証はまだ実行していません', 'No checks have run yet'),
    };
  const text =
    total === 1
      ? list(first.command).join(' ')
      : say(`${total} 件のコマンドを実行`, `Ran ${amount(total, 'command')}`);
  if (failed)
    return {
      label: say('失敗', 'Failed'),
      tone: 'attention',
      text: total === 1 ? text : say(`${total} 件中 ${failed} 件が失敗`, `${failed} of ${total} failed`),
    };
  return t.candidate && t.checked === t.candidate.digest
    ? { label: say('成功', 'Passed'), tone: 'good', text }
    : {
        label: say('未確定', 'Not confirmed'),
        tone: 'hold',
        text: say(
          '今の差分に対する結果か確認できません',
          'Cannot confirm that these results are for the current changes',
        ),
      };
}

export function testFiles(check: CheckView): string {
  if (check.exit !== 0) return '';
  const passed = check.test_selection?.count ?? 0;
  const skipped = check.test_selection?.skipped ?? 0;
  const counts =
    passed + skipped > 0
      ? say(
          `テストファイル 合格 ${passed} スキップ ${skipped}`,
          `Test files: ${passed} passed, ${skipped} skipped`,
        )
      : '';
  if (counts && passed === list(check.test_selection?.files).length) return counts;
  const incomparable = say(
    'この出力からテストファイルの一覧は比較できません。',
    'The list of test files cannot be compared from this output.',
  );
  return [counts, incomparable].filter(Boolean).join('\n');
}

// 検査対象や操作の比較も reports に入るため、必須の観点だけを数える。
export function observations(t: TaskView): { received: number; total: number } {
  const lenses = Object.keys(OBSERVERS);
  return { received: lenses.filter((lens) => t.reports?.[lens]).length, total: lenses.length };
}

export function judgmentWait(t: TaskView): string {
  if (t.measuring) return say('操作の比較後に判断します', 'The decision will follow the behavior comparison');
  const received = Object.keys(t.reports ?? {}).length;
  if (t.stage === 'verify' && (received > 0 || [t.active, ...list(t.peers)].some((a) => a?.verify_id)))
    return say(
      'コードの観測と機械検証を進めています。判定は検証後です',
      'Code observation and automated verification are in progress. The decision will follow verification',
    );
  if (t.stage === 'observe')
    return say('同じ版の観測を待っています', 'Waiting for observations of the same version');
  if (t.stage === 'decide') return say('報告を照合しています', 'Comparing the reports');
  return say('検証の成功後に観測します', 'Observation will start after verification passes');
}

function totals(rows: readonly ResponseView[], names: Readonly<Record<string, string>>): string {
  return joined(
    Object.entries(names)
      .map(([use, name]) => ({ name, count: rows.filter((r) => r.use === use).length }))
      .filter(({ count }) => count > 0)
      .map(({ name, count }) => say(`${name} ${count} 件`, `${name}: ${count}`)),
  );
}

export function findingSummary(j: JudgmentView | undefined, wait: string): string {
  if (!j) return wait;
  const answered = list(j.responses).filter((r) => r.ref !== 'comparison-1' || r.use !== 'dismiss');
  const earlier = answered.filter((r) => r.ref.startsWith('earlier-'));
  const current = answered.filter((r) => !r.ref.startsWith('earlier-'));
  const findings = current.length
    ? totals(current, USES)
    : list(j.corrections).length
      ? say('統括が修正点を発見', 'The overall decision found something to fix')
      : say('指摘なし', 'No findings');
  if (!earlier.length) return findings;
  const past = totals(earlier, EARLIER_USES);
  return say(`${findings}。以前の問題　${past}`, `${findings}. Earlier problems – ${past}`);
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
const reportNames = (): Readonly<Record<Report['lens'], string>> => ({
  ...OBSERVERS,
  verification: say('検査対象の比較', 'Comparison of what was checked'),
  comparison: say('操作の比較', 'Behavior comparison'),
  earlier: say('以前の問題の再確認', 'Recheck of earlier problems'),
});

/** 以前の問題が記録された場所。参照名の番号は変えず、内部の名前だけを読める言葉にする。 */
function earlierPlace(file: string, line: number): string {
  const record = file
    .replace(/^decision-/, say('判断 ', 'Decision '))
    .replace(/^pull-/, say('公開後レビュー ', 'Post-publication review '));
  return say(`${record} の修正 ${line}`, `${record}, fix ${line}`);
}

// 報告は判定ではない。採否は、その報告に対する統括の回答だけから示す。
export function reportGroups(
  reports: ReportsView | null | undefined,
  judgment: JudgmentView | undefined,
  current: boolean,
): ReportGroup[] {
  const replies = new Map(list(judgment?.responses).map((r) => [r.ref, r]));
  return Object.entries(reportNames()).flatMap(([lens, label]) => {
    const report = reports?.[lens];
    // 現在の操作の比較は専用の欄に出す。
    if ((!report && !Object.hasOwn(OBSERVERS, lens)) || (current && lens === 'comparison')) return [];
    const earlier = lens === 'earlier';
    const rows = Object.entries(report?.signals ?? {}).map(([ref, signal]): SignalRow => {
      const reply = replies.get(ref);
      const dismissed = reply?.use === 'dismiss';
      const place = earlier
        ? earlierPlace(signal.file, signal.line)
        : signal.file
          ? `${signal.file}:${signal.line}`
          : '';
      const details: Fact[] = [
        [earlier ? say('必要だった結果', 'Required result') : say('影響', 'Impact'), signal.impact],
        [earlier ? say('当時の記録', 'Record at that time') : say('未確認', 'Unconfirmed'), signal.uncertainty],
        [say('判断の理由', 'Reason for the decision'), reply?.reason ?? ''],
      ];
      return {
        ref,
        fact: signal.fact,
        place,
        details: details.filter(([, value]) => value),
        label:
          lens === 'comparison' && dismissed
            ? say('追加修正なし', 'No further changes')
            : nameOf(earlier ? EARLIER_USES : USES, reply?.use, say('未判断', 'Not decided')),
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
        summary: report?.summary ?? say('観測を待っています', 'Waiting for the observation'),
        rows,
      },
    ];
  });
}

export function behaviorStatus(b: BehaviorView): Status {
  return lookup(BEHAVIOR_STATES, b.status) ?? { label: say('未完了', 'Incomplete'), tone: 'idle' };
}
export const conclusive = (b: BehaviorView): boolean => b.status === 'same' || b.status === 'different';

export function sampleText(sample: SampleView | undefined): string {
  if (!sample) return say('未測定', 'Not measured');
  return sample.status === 'ok' ? (sample.value ?? '') : nameOf(SAMPLES, sample.status, say('不明', 'Unknown'));
}

export function currentOperation(view: DetailView): (Status & { text: string }) | null {
  const { measuring, behavior } = view.task;
  if (measuring)
    return {
      label: say('未完了', 'Incomplete'),
      tone: 'idle',
      text: !measuring.input
        ? say('比較する操作を検討中です', 'Choosing what to compare')
        : measuring.before
          ? say('候補の結果を確認中です', 'Checking the result of the candidate')
          : say('原版の結果を確認中です', 'Checking the result of the original version'),
    };
  const current = list(behavior).find((b) => b.id === view.current_behavior_id);
  if (!current) return null;
  const reason = list(view.judgment?.responses).find((r) => r.ref === 'comparison-1')?.reason;
  return {
    ...behaviorStatus(current),
    text: [nameOf(TRENDS, current.trend), reason || current.summary].filter(Boolean).join(say('。', '. ')),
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
      kind: nameOf(OUTPUT_KINDS, output.kind, say('成果', 'Result')),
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
