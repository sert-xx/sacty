// 新しい依頼の入力と、設定に照らした選択、送る内容。
// 案内は画面の言語で作る。送る値とサンプルは、画面の言語によらず同じにする。
import { joined } from '@/features/contexts/model';
import { names, say, text, type Text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { projectNames, registration } from '@/lib/projects';
import type {
  Catalog,
  CatalogProject,
  Lens,
  NewTaskInput,
  ProjectPreview,
  TargetDefinition,
  TaskMode,
  TaskRow,
} from '@/lib/types';
import type { Option } from './fields';
import { callsAgent, delegates, development, questions } from './modes';
import {
  isLocal,
  issueRepositories,
  limitOf,
  needsCode,
  onlyTarget,
  readIssueUrl,
  takesPack,
  type Targets,
  targetsOf,
} from './registered';
import {
  imageLabel,
  isUnread,
  missingReason,
  runnable,
  type RunPlan,
  runPlan,
  runProblem,
  runValue,
} from './runs';

export { isOutdated, isRefused, messageOf, needsReread } from './failure';
export { callsAgent, changesCode, delegates, modeLabels, modeNotes } from './modes';
export { backendLabel, demoNote, draftNote, modeNote, scopeNote, sendNote } from './notes';

/** 入力中の内容。空の選択は「設定の既定値に従う」を表す。選択欄の値は settle で候補に照らす。 */
export interface Draft {
  project: string;
  /** Git で登録したプロジェクトの作業対象。空なら、コードを読まないか、1 つに決まる対象を使う。 */
  target: string;
  /** 読み直す前に使うことになっていた作業対象。読み直した後、自動で別の対象に替わるのを防ぐ。 */
  shown: string;
  mode: string;
  source: 'manual' | 'issue';
  request: string;
  title: string;
  criteria: string;
  issue: string;
  context: string;
  backend: string;
  environment: string;
  paths: string;
  lenses: Lens[];
  refs: string[];
}

/** 入力を設定と照合した後の、実際に使う選択と候補。 */
export interface Plan {
  projects: string[];
  project: string;
  modes: TaskMode[];
  mode: TaskMode;
  contexts: string[];
  /** 空なら、作業環境に合わせるか、登録した Git で決まる。人が選んだ名前は、backend と同じく残す。 */
  context: string;
  backends: string[];
  /** 人が選んだ名前は、候補から消えても残す。黙って既定に替えず、lostChoice で見つけて止める。 */
  backend: string;
  /** 許可された作業環境のうち、この実行先で使えるもの。許可された名前の全体は run.permitted にある。 */
  environments: string[];
  /** 空なら自動選択。人が選んだ名前は、backend と同じく残す。 */
  environment: string;
  /** 使う実行先とイメージ。プロジェクトか、要る作業対象が決まるまではない。 */
  run?: RunPlan;
  github: string;
  notes: boolean;
  preparing: boolean;
  issue: boolean;
  demo: Demo;
  /** Git で登録したプロジェクトのときだけある。 */
  registered?: RegisteredPlan;
}

/** この依頼で動き得るイメージが、デモ応答だけを返すか。some は、作業環境が決まるまで分からない。 */
export type Demo = 'none' | 'some' | 'all';

export interface RegisteredPlan extends Targets {
  /** 実際に使う対象。空なら、コードを取得しない。 */
  target: string;
  /** 選んでいたが、今は使えない対象。別の対象や「対象なし」に黙って置き換えない。 */
  lost: string;
  /** 人が選ばなくても 1 つに決まった。 */
  automatic: boolean;
  /** 対象のコードを、対象の URL ではなく、サービス側に用意したコピーから読む。 */
  local: boolean;
  /** 対象の定義で絞られた取得範囲。空ならリポジトリ全体。 */
  sources: string[];
  /** 対象の定義で絞られた変更範囲。省かれていれば取得範囲と同じ。空ならリポジトリ全体。 */
  scope: string[];
  /** Issue を読み込める GitHub のリポジトリ。対象の名前で引く。 */
  repositories: Record<string, string>;
  /** 差分を承認する前にドラフト PR を自動で作る対象と、その作成先。今の実行先ではデモ応答だけになる対象を除く。 */
  drafts: Record<string, string>;
  /** 確認した内容の識別値。空なら、まだ確認できていない。 */
  preview: string;
  /** 識別値が含む AI の送信先。設定の一覧とは読んだ時が違うので、こちらを見せる。 */
  recipients: Catalog['recipients'];
  /** 規約を読めない理由。ある間は受け付けられない。 */
  unready: string;
  /** 使うスキルの補助ファイルを渡せない、今の実行先。空なら、そのまま使える。 */
  unfit: string;
}

export type FieldName =
  | 'project'
  | 'mode'
  | 'target'
  | 'request'
  | 'title'
  | 'criteria'
  | 'issue'
  | 'paths'
  | 'context'
  | 'backend'
  | 'environment'
  | 'refs';

export interface Problem {
  field?: FieldName;
  /** check が返すものは、読むたびに今の言語の文になる。写さずに、そのまま持つ。 */
  message: string;
  /** 入力ではなく、プロジェクトの確認で止まっている。確認が進んだら案内を替える。 */
  unchecked?: true;
  /** 確認した内容が更新されたために断られた。変更点の案内が出たら、そちらに任せる。 */
  outdated?: boolean;
  /** 見せていない内容がある。今の内容を読み直してから、押し直してもらう。 */
  reread?: true;
}

/** 選んでいたが、今は使えないもの。別のものに替えず、選び直すまで送らない。 */
export interface LostChoice {
  field: 'target' | 'environment' | 'context' | 'backend';
  /** 画面に出す欄の名前。判定には field を使う。 */
  label: string;
  /** 登録名。訳さない。 */
  name: string;
}

const lostLabels = names<LostChoice['field']>({
  target: text('作業対象', 'Repository'),
  environment: text('作業環境', 'Environment'),
  context: text('規約', 'Rules'),
  backend: text('実行先', 'Backend'),
});

/** 統括がない設定で、受け入れ条件のほかに足せるレビュー観点。 */
export const optionalLenses: [Lens, Text][] = [
  ['scope', text('変更範囲', 'Scope of changes')],
  ['maintenance', text('保守性', 'Maintainability')],
];

export function blank(refs: string[] = []): Draft {
  return {
    project: '',
    target: '',
    shown: '',
    mode: '',
    source: 'manual',
    request: '',
    title: '',
    criteria: '',
    issue: '',
    context: '',
    backend: '',
    environment: '',
    paths: '',
    lenses: [],
    refs: [...refs],
  };
}

/**
 * 引き継ぐ成果に合う種類の初期値。承認していない開発の提案は、開発の提案として続ける。
 * 自動で選ぶ種類のまま送ると、作業環境を決めない相談になり、また承認できない提案になり得る。
 */
export function continuedMode({ outputs, state }: Pick<TaskRow, 'outputs' | 'state'>, ref: string): string {
  const kind = outputs?.find((output) => output.ref === ref)?.kind;
  return state === 'proposal' && kind === 'plan' ? 'plan' : '';
}

/**
 * 書いた文章は残し、プロジェクトごとに意味が変わる選択を既定に戻す。Issue の番号と変更範囲は別のリポジトリでは
 * 違うものを指すので消す。Issue の URL はリポジトリも表すので残す。最初に選ぶときは、前のリポジトリがないので消さない。
 */
export function changeProject(draft: Draft, project: string): Draft {
  const moved = draft.project !== '' && draft.project !== project;
  return {
    ...draft,
    project,
    target: '',
    shown: '',
    context: '',
    backend: '',
    environment: '',
    issue: moved && !readIssueUrl(draft.issue) ? '' : draft.issue,
    paths: moved ? '' : draft.paths,
    refs: [],
  };
}

/** プロジェクトを替えると消える入力。 */
export type Dropped = Pick<
  Draft,
  'issue' | 'paths' | 'refs' | 'target' | 'environment' | 'backend' | 'context'
>;

/**
 * before から after に替えて消えた入力。last は前に替えたときの分で、入力し直していなければ残す。
 * 知らせるためだけに使い、入力や送る内容には戻さない。
 */
export function droppedFrom(before: Dropped, after: Dropped, last: Dropped = blank()): Dropped {
  // 残っている入力は含めない。後で本人が消しても、引き継がなかったとは言わない。
  const lost = (name: Exclude<keyof Dropped, 'refs'>): string =>
    after[name] ? '' : before[name] || last[name];
  const refs = before.refs.length ? before.refs : last.refs;
  return {
    issue: lost('issue'),
    paths: lost('paths'),
    refs: after.refs.length ? [] : refs,
    target: lost('target'),
    environment: lost('environment'),
    backend: lost('backend'),
    context: lost('context'),
  };
}

/**
 * プロジェクトを替えて消した入力の知らせ。変更範囲の制限が外れたことと、指定した作業環境が自動選択に戻ったことに、
 * 送る前に気付けるようにする。入力し直したものは含めない。
 */
export function droppedNote(before: Dropped, after: Dropped): string {
  const dropped = [
    before.issue && !after.issue ? say('Issue 番号', 'issue number') : '',
    before.paths && !after.paths ? say('変更可能なパス', 'editable paths') : '',
    before.refs.length && !after.refs.length ? say('参照する成果', 'referenced results') : '',
    before.target && !after.target ? say('作業対象', 'repository') : '',
    before.environment && !after.environment ? say('作業環境', 'environment') : '',
    before.backend && !after.backend ? say('実行先', 'backend') : '',
    before.context && !after.context ? say('規約', 'rules') : '',
  ].filter(Boolean);
  if (!dropped.length) return '';
  // 元のプロジェクトに戻したときも合うよう、どのプロジェクトの指定だったかは言わない。
  return say(
    `プロジェクトを替えたため、${joined(dropped)}は引き継いでいません。必要なら入力し直してください。`,
    `Not carried over when you changed the project: ${joined(dropped)}. Enter them again if you need them.`,
  );
}

/** 読み直す前に、使うことになっていた対象を控える。まだ決まっていなければ、前に控えたものを残す。 */
export function rememberTarget(draft: Draft, plan: Plan): Draft {
  const target = plan.registered?.target;
  return target ? { ...draft, shown: target } : draft;
}

/**
 * 入力を直した後の内容。見せていた既定のプロジェクトと種類も選んだものとして残し、後で設定が替わっても黙って替えない。
 * fixed は projectOf と同じ。引き継ぐ成果を確かめている間は、合う種類がまだ分からないので決めない。その間に書いた
 * 依頼の種類は、確かめられた時に rememberKind が控える。
 */
export function edited(draft: Draft, plan: Plan, change: Partial<Draft>, fixed?: string): Draft {
  return {
    ...draft,
    project: draft.project || plan.project,
    mode: draft.mode || (fixed === '' ? '' : plan.mode),
    ...change,
  };
}

function choose(value: string, list: string[], fallback = ''): string {
  if (list.includes(value)) return value;
  return list.includes(fallback) ? fallback : (list[0] ?? '');
}

/** 人が選ばないときに使う実行先。設定の既定が候補になければ、先頭の候補にする。 */
export const defaultBackend = ({ backend }: Pick<Catalog, 'backend'>, backends: string[]): string =>
  choose('', backends, backend);

/** 人が選ばなくても決まるプロジェクト。候補が 1 件でも、Git で登録したものは選ばれるまで読まない。 */
function onlyProject(catalog: Catalog): string {
  const [name = '', ...others] = projectNames(catalog);
  return others.length || registration(catalog, name) ? '' : name;
}

/**
 * 依頼するプロジェクト。fixed は参照元で決まるプロジェクトで、確認中は空文字列。
 * 候補が複数あるときと、指定したプロジェクトが設定にないときは、黙って決めずに空にする。
 */
export function projectOf(catalog: Catalog, draft: Draft, fixed?: string): string {
  const wanted = fixed ?? (draft.project || onlyProject(catalog));
  return projectNames(catalog).includes(wanted) ? wanted : '';
}

/**
 * 作業環境を使う依頼では、そのイメージが実行先のものに代わる。基本のイメージも動き得るのは、作業環境を使わない
 * 依頼と、1 つの対象に候補が複数あり、その中から AI が選ぶ依頼だけ。places は、動き得る対象ごとの候補。
 * base は登録したプロジェクトの基本の作業環境で、デモ用と分からなければ実行先に従う。
 */
function demoOf({ backends }: Catalog, name: string, places: string[][], delegated: boolean, base = ''): Demo {
  const backend = lookup(backends, name);
  const simulated = (environment: string) => Boolean(backend?.demo_environments?.includes(environment));
  const images = places.flat().map(simulated);
  const choosing = delegated && places.some((environments) => environments.length > 1);
  if (choosing || !images.length) images.push(simulated(base) || Boolean(backend?.demo));
  if (images.every(Boolean)) return 'all';
  return images.some(Boolean) ? 'some' : 'none';
}

/** 入力を現在の設定に照らす。preview は、Git で登録したプロジェクトを確認できたときだけ渡す。 */
export function settle(catalog: Catalog, draft: Draft, fixed?: string, preview?: ProjectPreview): Plan {
  const projects = projectNames(catalog);
  const project = projectOf(catalog, draft, fixed);
  if (registration(catalog, project)) {
    return settleRegistered(catalog, draft, { projects, project }, fixed !== undefined, preview);
  }
  const p: CatalogProject | undefined = catalog.projects[project];
  const notes = p?.source === 'notes';
  const permitted = p?.environments ?? [];
  const contexts = p?.contexts ?? [];
  const backends = p?.backends ?? [];
  const github = p?.github ?? '';

  const modes: TaskMode[] = catalog.orchestrator
    ? [...questions, ...(notes ? [] : development)]
    : ['auto', 'plan', 'quick'];
  if (permitted.length && fixed === undefined) modes.push('prepare');
  const mode = modes.find((name) => name === draft.mode) ?? modes[0];
  const preparing = mode === 'prepare';
  // 作業環境があれば、規約は受付時に決まる作業環境に合わせる。
  const standard = permitted.length ? '' : choose('', contexts, catalog.context);
  const backend = (p && draft.backend) || defaultBackend(catalog, backends);
  const environment = p ? draft.environment : '';
  // 作業環境があれば、コードを変えない種類でも使う。
  const picked = ['', draft.backend, environment, ''];
  const run = p && runPlan({ backend, environment, permitted }, p.runs, picked);
  const environments = runnable(permitted, run?.choice);
  return {
    projects,
    project,
    modes,
    mode,
    contexts,
    context: (p && draft.context) || standard,
    backends,
    backend,
    environments,
    environment,
    run,
    github,
    notes,
    preparing,
    issue: draft.source === 'issue' && github !== '' && !preparing,
    demo: demoOf(
      catalog,
      backend,
      [environment ? [environment] : environments],
      delegates(catalog, { mode, preparing }),
    ),
  };
}

/**
 * 前に使うことになっていた対象が、使えなくなったか、自動で別の対象に替わるときの、前の対象。
 * 人が選んでいたものとして扱い、残った対象へ黙って替えずに選び直してもらう。
 */
function replaced(shown: string, single: string, usable: string[]): string {
  if (shown === single) return '';
  return single || !usable.includes(shown) ? shown : '';
}

/** Issue を読み込めるリポジトリの並び。なければ空文字列。 */
const listRepositories = (repositories: Record<string, string>): string =>
  joined([...new Set(Object.values(repositories))]);

/** 確認が済むまでは、対象の有無で変わる種類と Issue の欄も残し、読み直す間に書きかけの入力を隠さない。 */
function settleRegistered(
  catalog: Catalog,
  draft: Draft,
  chosen: Pick<Plan, 'projects' | 'project'>,
  child: boolean,
  preview: ProjectPreview | undefined,
): Plan {
  const codable = !preview || targetsOf(preview, true).usable.length > 0;
  const modes: TaskMode[] = catalog.orchestrator
    ? [...questions, ...development].filter((mode) => codable || !needsCode(mode))
    : ['auto', 'plan', 'quick'];
  if (codable && !child) modes.push('prepare');
  const mode = modes.find((name) => name === draft.mode) ?? modes[0];
  const preparing = mode === 'prepare';
  // 読み直して開発を選べなくなったときは、本人が選び直すまで、控えた対象を読むだけの相談に替えない。
  const coding = needsCode(mode) || (draft.shown !== '' && needsCode(draft.mode));
  const targets: Targets = preview ? targetsOf(preview, coding) : { usable: [], readable: [], broken: [] };
  const repositories = preview ? issueRepositories(preview, coding) : {};
  const github = listRepositories(repositories);
  const issue = draft.source === 'issue' && (!preview || github !== '') && !preparing;

  let single = '';
  if (preview && !draft.target) {
    const link = issue ? readIssueUrl(draft.issue) : null;
    if (link) single = onlyTarget(preview, coding, link.github);
    else if (!issue && needsCode(mode)) single = onlyTarget(preview, coding);
  }
  // 使える対象がなくなると選べる種類も減るため、選んでいた種類でも、対象が要る依頼かを確かめる。
  const needed = draft.source === 'issue' || needsCode(mode) || needsCode(draft.mode);
  const wanted = draft.target || (needed ? replaced(draft.shown, single, targets.usable) : '');
  const picked = targets.usable.includes(wanted) ? wanted : '';
  const lost = preview && !picked ? wanted : '';
  const found = wanted ? '' : single;
  const target = picked || found;
  const defined: TargetDefinition | undefined = preview?.definition.targets[target];
  // コードを変えない依頼は、対象があっても基本の環境で動く。
  const selecting = defined !== undefined && needsCode(mode);
  // 許可された名前はサーバーが決める。定義で環境を省いた対象でも、ここから指定できる。
  const permitted = (name: string): string[] =>
    lookup(preview?.environments ?? {}, name) ?? preview?.definition.targets[name]?.environments ?? [];
  const environment = selecting ? draft.environment : '';
  const backends = Object.keys(catalog.backends).sort();
  const backend = draft.backend || defaultBackend(catalog, backends);
  const runsOf = (name: string) => (name ? lookup(preview?.target_runs ?? {}, name) : preview?.runs);
  // 許可されていても、この実行先で使えない作業環境では動かない。
  const available = (name: string) => runnable(permitted(name), lookup(runsOf(name) ?? {}, backend));
  const environments = selecting ? available(target) : [];
  // 要る対象が決まらない間は、どの組み合わせを見せるかも決まらない。
  const placed = preview !== undefined && !lost && (target !== '' || (!issue && !needsCode(mode)));
  const run = placed
    ? runPlan(
        { backend, environment, permitted: selecting ? permitted(target) : [], registered: true },
        runsOf(target),
        [target, draft.backend, environment, selecting ? 'code' : ''],
      )
    : undefined;
  // 対象が決まらない間は、選べる対象の作業環境をすべて候補に数える。候補が複数あるかは、対象ごとに見る。
  const open = needsCode(mode) && !target ? targets.usable.map(available) : [environments];
  const base = preview?.definition.base_environment;
  const delegated = delegates(catalog, { mode, preparing });
  const drafts = Object.entries(preview?.pr_first ?? {}).filter(
    ([name]) => demoOf(catalog, backend, [available(name)], delegated, base) !== 'all',
  );
  return {
    ...chosen,
    modes,
    mode,
    contexts: [],
    context: '',
    backends,
    backend,
    environments,
    environment,
    run,
    github,
    notes: !issue && !wanted && !needsCode(mode),
    preparing,
    issue,
    demo: demoOf(catalog, backend, environment ? [[environment]] : open, delegated, base),
    registered: {
      ...targets,
      target,
      lost,
      automatic: found !== '',
      local: preview !== undefined && isLocal(preview, target),
      sources: defined?.source_paths ?? [],
      scope: defined?.allowed_paths ?? defined?.source_paths ?? [],
      repositories,
      drafts: Object.fromEntries(drafts),
      preview: preview?.preview ?? '',
      recipients: preview?.recipients,
      unready: preview?.context_fault?.message ?? '',
      unfit: preview && !takesPack(preview, backend) ? backend : '',
    },
  };
}

/** 選び直しが要るもののうち、先に直すもの。使える作業環境は作業対象で決まるので、対象から直す。 */
export function lostChoice(plan: Plan): LostChoice | null {
  const { backend, backends, context, contexts, environment, environments, registered } = plan;
  const lost = (field: LostChoice['field'], name: string) => ({ field, label: lostLabels[field], name });
  if (registered?.lost) return lost('target', registered.lost);
  if (environment && !environments.includes(environment)) return lost('environment', environment);
  if (context && !contexts.includes(context)) return lost('context', context);
  if (backend && !backends.includes(backend)) return lost('backend', backend);
  return null;
}

/** 選んでいた名前が候補になければ、使えないことを添えて先頭に残す。 */
export function keepLost(value: string, options: Option[]): Option[] {
  if (!value || options.some(([name]) => name === value)) return options;
  return [[value, say(`${value}（今は使えません）`, `${value} (cannot be used right now)`)], ...options];
}

/** 作業環境の選択肢。使うイメージと、デモ応答を使うものを、選ぶ前に見分けられるようにする。 */
export function environmentOptions(catalog: Catalog, plan: Plan): Option[] {
  const { backend, environment, environments, run } = plan;
  const usable = environments.map((name): Option => {
    const simulated = demoOf(catalog, backend, [[name]], false) === 'all';
    const image = lookup(run?.choice?.environments ?? {}, name);
    const label = simulated ? say(`${name}（デモ応答）`, `${name} (demo responses)`) : name;
    return [name, image ? `${label} · ${imageLabel(image)}` : label];
  });
  const automatic = usable.length ? say('自動選択', 'Automatic selection') : say('指定しない', 'Not specified');
  return keepLost(environment, [['', automatic], ...usable]);
}

/** 作業対象の選択欄。決まらないうちは、次にすることが分かる空の項目を選んだ状態にする。 */
export function targetField(draft: Draft, plan: Plan): { value: string; options: Option[] } | null {
  const { registered } = plan;
  if (!registered) return null;
  const { automatic, lost, preview, target, usable } = registered;
  if (!preview) return draft.target ? { value: draft.target, options: [[draft.target, draft.target]] } : null;
  if (!usable.length && !lost) return null;
  const options = keepLost(
    lost,
    // 選んでから開発を断られないよう、読むだけの対象を見分けられるようにする。
    usable.map((name): Option => {
      const limited = limitOf(registered, name) !== '';
      return [name, limited ? say(`${name}（今は読むだけ）`, `${name} (read-only right now)`) : name];
    }),
  );
  // 対象が要る依頼では、未選択に戻すと残った 1 つに決まってしまうので、名前で選んでもらう。
  const unselectable = automatic || (lost !== '' && needsCode(plan.mode));
  if (unselectable && !plan.issue) return { value: target || lost, options };
  let first = needsCode(plan.mode)
    ? say('選んでください', 'Choose one')
    : say('作業先なし（コードを読みません）', 'No repository (no code is read)');
  if (plan.issue)
    first = automatic
      ? say(`Issue に合わせる（${target}）`, `Match the Issue (${target})`)
      : say('Issue のリポジトリに合わせる', 'Match the repository of the Issue');
  return { value: automatic ? '' : target || lost, options: [['', first], ...options] };
}

/**
 * 構成を調べる作業対象。決まらない間は null にして、選んだ対象と違うものを調べない。
 * 登録を使わないプロジェクトでは、対象が運用設定で決まるので空文字列にする。
 */
export function surveyTarget(plan: Plan): string | null {
  if (!plan.project || plan.notes) return null;
  if (!plan.registered) return '';
  const { target } = plan.registered;
  // 適合する作業環境も調べるので、読むだけの対象では受け付けられない。
  return target && !limitOf(plan.registered, target) ? target : null;
}

/** 使える作業環境は実行先ごとに違うので、依頼で送るものと同じ実行先を渡す。 */
export function surveyPath(project: string, target: string, backend: string): string {
  const choices = Object.entries({ target, backend }).filter(([, value]) => value);
  const query = choices.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&');
  return `/api/projects/${encodeURIComponent(project)}/survey${query ? `?${query}` : ''}`;
}

export function split(value: string): string[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** サーバーと同じく、UTF-16 の単位ではなく文字（コードポイント）で数える。 */
const size = (value: string) => Array.from(value).length;

/** サーバーは、制御文字と文字の向きを変える記号を含むタイトルを受け取らない。 */
function clean(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const marker = /^(?:(?:#{1,6}|[-*+>]|\d+[.)])\s+|[・●■]\s*)(?:\[[ xX]\]\s+)?/;
const titleSize = 60;

/** 依頼文の最初の行から、一覧で見分けられる長さのタイトルを作る。 */
export function titleFrom(request: string): string {
  const line = request
    .split('\n')
    .map((value) => clean(value).replace(marker, ''))
    .find((value) => /[\p{L}\p{N}]/u.test(value));
  if (!line) return request.trim() ? '新しい依頼' : '';
  if (size(line) <= titleSize) return line.replace(/。$/, '');
  const sentence = line.split('。')[0];
  if (sentence && size(sentence) <= titleSize) return sentence;
  const head = Array.from(line).slice(0, titleSize - 1);
  return `${head.join('').trimEnd()}…`;
}

export function titleOf(draft: Draft): string {
  return clean(draft.title) || titleFrom(draft.request);
}

/** 案内を出したまま言語を切り替えても追従するよう、文は読むたびに作る。 */
const problemAt = (
  field: FieldName,
  message: () => string,
  rest: Pick<Problem, 'unchecked' | 'outdated' | 'reread'> = {},
): Problem => ({
  ...rest,
  field,
  get message() {
    return message();
  },
});

/** 今の内容を確認できていなければ、その理由を返す。 */
function checkPreview({ preview, unready }: RegisteredPlan): Problem | null {
  if (!preview)
    return problemAt(
      'project',
      () =>
        say(
          'プロジェクトの今の内容を確認できてから依頼してください。入力した内容は残っています。',
          'You can submit once the current state of the project has been checked. What you entered is kept.',
        ),
      { unchecked: true },
    );
  if (unready)
    return problemAt(
      'project',
      () =>
        say(
          `規約を読めないため、まだ依頼できません。${unready}`,
          `You cannot submit yet because the rules cannot be read. ${unready}`,
        ),
      { unchecked: true },
    );
  return null;
}

/** 対象を黙って決めずに、選び直す欄と理由を返す。 */
function checkTarget(draft: Draft, plan: Plan, registered: RegisteredPlan): Problem | null {
  const { repositories, target, usable } = registered;
  if (plan.issue) {
    const link = readIssueUrl(draft.issue);
    if (!link)
      return problemAt('issue', () =>
        say(
          'Issue の URL を https://github.com/所有者/リポジトリ/issues/番号 の形で入力してください。番号の後ろは含めません。',
          'Enter the Issue URL in the form https://github.com/owner/repository/issues/number. Do not include anything after the number.',
        ),
      );
    if (!Object.values(repositories).includes(link.github))
      return problemAt('issue', () =>
        say(
          `この Issue のリポジトリに合う、使える作業対象がありません。読み込めるのは ${listRepositories(repositories)} の Issue です。`,
          `No repository that can be used right now matches this Issue. Issues can be read from ${listRepositories(repositories)}.`,
        ),
      );
    if (!target)
      return problemAt('target', () =>
        say(
          'この Issue に合う作業対象を 1 つに決められません。選んでください。',
          'The repository for this Issue cannot be narrowed down to one. Choose one.',
        ),
      );
    if (repositories[target] !== link.github)
      return problemAt('target', () =>
        say(
          `作業対象 ${target} は、この Issue とは別のリポジトリです。どちらかを直してください。`,
          `Repository ${target} is not the repository of this Issue. Change one of them.`,
        ),
      );
    return null;
  }
  if (target || !needsCode(plan.mode)) return null;
  if (usable.length)
    return problemAt('target', () =>
      say(
        '作業対象を選んでください。複数の候補から自動では決めません。',
        'Choose a repository. It is not chosen automatically when there are several candidates.',
      ),
    );
  return problemAt('mode', () =>
    say(
      'このプロジェクトには、今使える作業対象がありません。調査や企画を選ぶか、対象の定義を直してもらってください。',
      'This project has no repository that can be used right now. Choose research or planning, or ask for the repository definition to be corrected.',
    ),
  );
}

/** 使えないと分かっている組み合わせと、まだ見せていない実行先では送らない。別のものへは替えない。 */
function checkRun(run: RunPlan | undefined): Problem | null {
  if (runProblem(run)) return problemAt('backend', () => runProblem(run));
  if (!run || !isUnread(run)) return null;
  return problemAt(
    'backend',
    () =>
      say(
        `実行先 ${run.backend} で使うイメージを、まだ確認できていません。今の内容を読み直すので、表示を確かめてから、もう一度「依頼する」を押してください。`,
        `The images used on backend ${run.backend} have not been checked yet. The current settings are being read again. Check what is shown, then select “Submit task” again.`,
      ),
    { outdated: true, reread: true },
  );
}

/** 選び直しが要る欄と、分かっていれば、使えない理由。理由はサーバーの文なので訳さない。 */
function lostProblem(plan: Plan, { field, name }: LostChoice): Problem {
  const limit = plan.registered && field === 'target' ? limitOf(plan.registered, name) : '';
  if (limit)
    return problemAt(field, () =>
      say(
        `作業対象 ${name} は、今は相談や調査だけに使えます。種類か作業対象を選び直してください。${limit}`,
        `Repository ${name} can be used only for consultation and research right now. Choose another kind of task or another repository. ${limit}`,
      ),
    );
  const reason = field === 'environment' ? missingReason(plan.run, name) : '';
  return problemAt(field, () =>
    say(
      `選んでいた${lostLabels[field]} ${name} は、今は使えません。選び直してください。${reason}`,
      `${lostLabels[field]} ${name} cannot be used right now. Choose again.${reason && ` ${reason}`}`,
    ),
  );
}

/** 画面だけで分かる不足を、送る前に返す。権限や範囲はサーバーが判断する。 */
export function check(draft: Draft, plan: Plan): Problem | null {
  if (!plan.project) {
    if (!plan.projects.length)
      return problemAt('project', () =>
        say(
          '今は依頼できるプロジェクトがありません。運用者に登録を確認してください。入力した内容は残っています。',
          'No project can accept tasks right now. Check the registration with your operator. What you entered is kept.',
        ),
      );
    // 成果を引き継ぐときは、プロジェクトを選ぶ欄を使えない。
    const unchosen = !draft.project && !draft.refs.length;
    return problemAt('project', () =>
      unchosen
        ? say('依頼するプロジェクトを選んでください。', 'Choose a project for this task.')
        : say('対象のプロジェクトを確認してください。', 'Check the project for this task.'),
    );
  }
  const unchecked = plan.registered ? checkPreview(plan.registered) : null;
  if (unchecked) return unchecked;
  const lost = lostChoice(plan);
  if (lost) return lostProblem(plan, lost);
  const unfit = plan.registered?.unfit;
  if (unfit)
    return problemAt('backend', () =>
      say(
        `実行先 ${unfit} には、使うスキルの補助ファイルを渡せません。別の実行先を選んでください。`,
        `Backend ${unfit} cannot receive the supporting files of the skills in use. Choose another backend.`,
      ),
    );
  const found = (plan.registered ? checkTarget(draft, plan, plan.registered) : null) ?? checkRun(plan.run);
  if (found) return found;
  if (plan.preparing) return null;
  if (!plan.notes && split(draft.paths).length > 64)
    return problemAt('paths', () =>
      say('変更可能なパスは 64 件以内で入力してください。', 'Enter no more than 64 editable paths.'),
    );
  if (plan.issue) {
    if (plan.registered) return null;
    const number = draft.issue.trim();
    const valid = /^\d+$/.test(number) && Number(number) >= 1 && Number(number) <= 2147483647;
    if (valid) return null;
    return problemAt('issue', () =>
      say('Issue 番号を半角の数字で入力してください。', 'Enter the Issue number using digits only.'),
    );
  }
  return checkText(draft, plan);
}

/** 文章で書く依頼の、題名、本文、条件。長さは、サーバーと同じ数え方で確かめる。 */
function checkText(draft: Draft, { mode }: Plan): Problem | null {
  const title = titleOf(draft);
  if (!title)
    return problemAt('request', () => say('依頼の内容を入力してください。', 'Enter what you want to request.'));
  if (size(draft.request.trim()) > 16000)
    return problemAt('request', () =>
      say(
        '依頼の内容は 16,000 文字以内で入力してください。',
        'Keep the request to 16,000 characters or fewer.',
      ),
    );
  if (size(title) > 180)
    return problemAt('title', () =>
      say('タイトルは 180 文字以内で入力してください。', 'Keep the title to 180 characters or fewer.'),
    );
  const criteria = split(draft.criteria);
  if (mode === 'quick' && !criteria.length)
    return problemAt('criteria', () =>
      say(
        '直接実装には受け入れ条件が 1 件以上必要です。',
        'Direct implementation needs at least one acceptance criterion.',
      ),
    );
  if (criteria.length > 5)
    return problemAt('criteria', () =>
      say('受け入れ条件は 5 件以内で入力してください。', 'Enter no more than 5 acceptance criteria.'),
    );
  if (new Set(criteria).size !== criteria.length || criteria.some((item) => size(item) > 140))
    return problemAt('criteria', () =>
      say(
        '受け入れ条件は、重複のない 140 文字以内の文にしてください。',
        'Keep each acceptance criterion to 140 characters or fewer, with no duplicates.',
      ),
    );
  return null;
}

export function toInput(catalog: Catalog, draft: Draft, plan: Plan): NewTaskInput {
  const { registered } = plan;
  const input: NewTaskInput = { project: plan.project, mode: plan.mode, backend: plan.backend };
  // どちらも、見た内容か送信先が今と違えば、サーバーが受け付けずに知らせる。
  if (registered) {
    // 規約は登録した Git で決まる。識別値は、規約のほかに送信先も含む。
    input.preview = registered.preview;
    if (registered.target) input.target = registered.target;
  } else {
    input.context = plan.context;
    // 一覧の確認値は、読む場所、範囲、PR の扱いを指す。前の版のサーバーは返さないので、付けずに送る。
    const shown = lookup(catalog.projects, plan.project)?.preview;
    if (shown) input.preview = shown;
    // 「送信先なし」も見せた内容なので、空の一覧のまま送る。
    if (catalog.recipients && callsAgent(plan)) input.recipients = catalog.recipients;
  }
  if (plan.environment) input.environment = plan.environment;
  // 実行先とイメージの確認値。何も選ばず、許可もしない。見せた後に替わっていれば、サーバーが受け付けずに知らせる。
  const run = plan.run && runValue(plan.run);
  if (run) input.run = run;
  if (!catalog.orchestrator) input.lenses = ['acceptance', ...draft.lenses];
  if (plan.preparing) return { ...input, title: '実装前の作業環境を確認' };
  if (catalog.orchestrator && draft.refs.length) input.from = draft.refs;
  if (!plan.notes) input.allowed_paths = split(draft.paths);
  if (plan.issue && registered) return { ...input, issue_url: draft.issue.trim() };
  if (plan.issue) return { ...input, issue: Number(draft.issue.trim()) };
  return {
    ...input,
    title: titleOf(draft),
    request: draft.request.trim(),
    criteria: split(draft.criteria),
  };
}

/** デモ応答だけで動かせるプロジェクトがあるときだけ、在庫表示の見本を返す。 */
export function sample(catalog: Catalog): Draft | null {
  for (const project of Object.keys(catalog.projects).sort()) {
    const { source, backends, environments, runs = {} } = catalog.projects[project];
    // 候補が複数なら、統括の有無によらず、基本のイメージもデモ応答を返す実行先に限る。
    const backend = backends?.find(
      (name) => demoOf(catalog, name, [environments], true) === 'all' && !lookup(runs, name)?.problem,
    );
    if (source === 'notes' || !backend) continue;
    return {
      ...blank(),
      project,
      backend,
      mode: 'quick',
      title: '在庫を超える出庫で残数が負になる',
      request: '残数の下限を 0 にしてください。通常の出庫処理は変更しません。',
      criteria: [
        '在庫より多く出庫した場合は 0 を返す',
        '在庫を使い切った場合は 0 を返す',
        '通常の出庫では差し引いた数を返す',
      ].join('\n'),
    };
  }
  return null;
}

const ownerAndEdition = (ref: string): [string, string] => {
  const [owner = '', edition = ''] = ref.split('@');
  return [owner, edition];
};

export const ownerOf = (ref: string): string => ownerAndEdition(ref)[0];

/** 同じプロジェクトの、引き継ぎを止めていない成果。依頼ごとに新しい版から並べる。 */
export function selectable(rows: TaskRow[], project: string, selected: string[]): string[] {
  return rows
    .filter((row) => row.project === project)
    .flatMap((row) => [...(row.outputs ?? [])].reverse())
    .filter((output) => !output.withdrawn && !selected.includes(output.ref))
    .map((output) => output.ref);
}

export function titleOfRef(rows: TaskRow[], ref: string): string {
  const owner = ownerOf(ref);
  return rows.find((row) => row.id === owner)?.title ?? say('参照資料', 'Referenced document');
}

/** 固定した版を見分ける、短い識別番号と版番号。長い題名と一緒に省かれないよう、題名とは分けて示せる。 */
export function editionOfRef(ref: string): string {
  const [owner, edition] = ownerAndEdition(ref);
  return `${owner.slice(0, 8)} · r${edition}`;
}

export function describeRef(rows: TaskRow[], ref: string): string {
  return `${titleOfRef(rows, ref)} · ${editionOfRef(ref)}`;
}
