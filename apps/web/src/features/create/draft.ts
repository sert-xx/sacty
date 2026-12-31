import { ApiError } from '@/lib/api';
import { lookup } from '@/lib/lookup';
import { projectNames, registration } from '@/lib/projects';
import { recipientNote } from '@/lib/recipients';
import type {
  Catalog,
  CatalogBackend,
  CatalogProject,
  Lens,
  NewTaskInput,
  ProjectPreview,
  TargetDefinition,
  TaskMode,
  TaskRow,
} from '@/lib/types';
import type { Option } from './fields';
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
  environments: string[];
  /** 空なら自動選択。人が選んだ名前は、backend と同じく残す。 */
  environment: string;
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
  | 'environment';

export interface Problem {
  field?: FieldName;
  message: string;
  /** 入力ではなく、プロジェクトの確認で止まっている。確認が進んだら案内を替える。 */
  unchecked?: true;
  /** 確認した内容が更新されたために断られた。変更点の案内が出たら、そちらに任せる。 */
  outdated?: boolean;
}

/** 選んでいたが、今は使えないもの。別のものに替えず、選び直すまで送らない。 */
export interface LostChoice {
  field: 'target' | 'environment' | 'context' | 'backend';
  label: string;
  name: string;
}

export const modeLabels: Record<TaskMode, string> = {
  ask: '依頼文から自動で選ぶ',
  research: '調査のみ',
  epic: 'エピックの起案',
  'research-epic': '調査とエピックの起案',
  page: '利用者向けページの下書き',
  inspect: '依存関係・設定の点検',
  plan: '開発 · 提案を先に承認',
  quick: '開発 · 直接実装（条件が必要）',
  auto: '開発 · 条件があれば直接実装',
  prepare: '作業環境を事前に確認',
};

export const modeNotes: Record<TaskMode, string> = {
  prepare: '未変更の版で環境を準備し、検証結果を保存します。コードを変更せず、AI も呼び出しません。',
  ask: '調査・企画・下書き・点検は成果を返して終了します。開発は提案への承認後に始まります。',
  research: '根拠と未確認事項を含む回答を返します。',
  epic: 'エピックを下書きします。チケットは発行しません。',
  'research-epic': '調査結果と、それに基づく企画を一度に返します。',
  inspect: '登録された検査だけを実行します。AI は呼び出さず、変更も行いません。',
  page: '利用者が読むページを下書きします。外部への反映は別の操作です。',
  plan: '要件と設計を確認してから実装を始めます。',
  quick: '受け入れ条件に沿って、すぐに実装を始めます。',
  auto: '条件があれば直接実装し、空欄なら要件と設計を提案します。',
};

const questions: TaskMode[] = ['ask', 'research', 'epic', 'research-epic', 'page', 'inspect'];
const development: TaskMode[] = ['plan', 'quick', 'auto'];

const backendKinds: Record<CatalogBackend['kind'], string> = {
  docker: 'Docker',
  kubernetes: 'Kubernetes',
  manager: 'Agent Manager',
  http: 'HTTP API',
};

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

/** プロジェクトを替えて消した入力の知らせ。変更範囲の制限が外れたことに、送る前に気付けるようにする。 */
export function droppedNote(before: Draft, after: Draft): string {
  const names = [
    before.issue !== after.issue ? 'Issue 番号' : '',
    before.paths !== after.paths ? '変更可能なパス' : '',
    before.refs.length > after.refs.length ? '参照する成果' : '',
  ].filter(Boolean);
  if (!names.length) return '';
  return `前のプロジェクトの${names.join('、')}は引き継いでいません。必要なら入力し直してください。`;
}

/** 読み直す前に、使うことになっていた対象を控える。まだ決まっていなければ、前に控えたものを残す。 */
export function rememberTarget(draft: Draft, plan: Plan): Draft {
  const target = plan.registered?.target;
  return target ? { ...draft, shown: target } : draft;
}

function choose(value: string, list: string[], fallback = ''): string {
  if (list.includes(value)) return value;
  return list.includes(fallback) ? fallback : (list[0] ?? '');
}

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
 * 作業環境を使う依頼では、そのイメージが実行先のものに代わる。候補が 1 つでなければ、基本のイメージも動き得る。
 * base は登録したプロジェクトの基本の作業環境で、デモ用と分からなければ実行先に従う。
 */
function demoOf({ backends }: Catalog, name: string, environments: string[], base = ''): Demo {
  const backend = lookup(backends, name);
  const simulated = (environment: string) => Boolean(backend?.demo_environments?.includes(environment));
  const images = environments.map(simulated);
  if (images.length !== 1) images.push(simulated(base) || Boolean(backend?.demo));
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
  const environments = p?.environments ?? [];
  const contexts = p?.contexts ?? [];
  const backends = p?.backends ?? [];
  const github = p?.github ?? '';

  const modes: TaskMode[] = catalog.orchestrator
    ? [...questions, ...(notes ? [] : development)]
    : ['auto', 'plan', 'quick'];
  if (environments.length && fixed === undefined) modes.push('prepare');
  const mode = modes.find((name) => name === draft.mode) ?? modes[0];
  const preparing = mode === 'prepare';
  // 作業環境があれば、規約は受付時に決まる作業環境に合わせる。
  const standard = environments.length ? '' : choose('', contexts, catalog.context);
  const backend = (p && draft.backend) || choose('', backends, catalog.backend);
  const environment = p ? draft.environment : '';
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
    github,
    notes,
    preparing,
    issue: draft.source === 'issue' && github !== '' && !preparing,
    demo: demoOf(catalog, backend, environment ? [environment] : environments),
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
  const github = [...new Set(Object.values(repositories))].join('、');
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
  const environments = selecting ? permitted(target) : [];
  const environment = selecting ? draft.environment : '';
  const backends = Object.keys(catalog.backends).sort();
  const backend = draft.backend || choose('', backends, catalog.backend);
  // 対象が決まらない間は、選べる対象の作業環境をすべて候補に数える。
  const open = needsCode(mode) && !target ? [...new Set(targets.usable.flatMap(permitted))] : environments;
  const base = preview?.definition.base_environment;
  const drafts = Object.entries(preview?.pr_first ?? {}).filter(
    ([name]) => demoOf(catalog, backend, permitted(name), base) !== 'all',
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
    github,
    notes: !issue && !wanted && !needsCode(mode),
    preparing,
    issue,
    demo: demoOf(catalog, backend, environment ? [environment] : open, base),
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
  if (registered?.lost) return { field: 'target', label: '作業対象', name: registered.lost };
  if (environment && !environments.includes(environment))
    return { field: 'environment', label: '作業環境', name: environment };
  if (context && !contexts.includes(context)) return { field: 'context', label: '規約', name: context };
  if (backend && !backends.includes(backend)) return { field: 'backend', label: '実行先', name: backend };
  return null;
}

/** 選んでいた名前が候補になければ、使えないことを添えて先頭に残す。 */
export function keepLost(value: string, options: Option[]): Option[] {
  if (!value || options.some(([name]) => name === value)) return options;
  return [[value, `${value}（今は使えません）`], ...options];
}

/** 作業環境の選択肢。デモ応答を使うものを、選ぶ前に見分けられるようにする。 */
export function environmentOptions(catalog: Catalog, plan: Plan): Option[] {
  const { backend, environment, environments } = plan;
  const names = environments.map((name): Option => {
    const simulated = demoOf(catalog, backend, [name]) === 'all';
    return [name, simulated ? `${name}（デモ応答）` : name];
  });
  return keepLost(environment, [['', names.length ? '自動選択' : '指定しない'], ...names]);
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
    usable.map((name): Option => [name, limitOf(registered, name) ? `${name}（今は読むだけ）` : name]),
  );
  // 対象が要る依頼では、未選択に戻すと残った 1 つに決まってしまうので、名前で選んでもらう。
  const unselectable = automatic || (lost !== '' && needsCode(plan.mode));
  if (unselectable && !plan.issue) return { value: target || lost, options };
  let first = needsCode(plan.mode) ? '選んでください' : '作業先なし（コードを読みません）';
  if (plan.issue) first = automatic ? `Issue に合わせる（${target}）` : 'Issue のリポジトリに合わせる';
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

/**
 * 登録したプロジェクトの相談は作業環境を決めずに受け付けるので、出た提案を承認できない。
 * 開発と決めている人が依頼をやり直さずに済むよう、送る前に選ぶ種類を示す。
 */
export function modeNote(plan: Plan): string {
  if (plan.registered && plan.mode === 'ask') {
    const reading = plan.notes ? '依頼文・規約・資料だけを使い、コードは取得しません。' : '';
    // 使える作業対象がなければ開発の種類は候補にないので、選ぶようには案内しない。
    if (!plan.modes.includes('plan'))
      return `${reading}調査や企画などの成果を返します。今は開発に使える作業対象がありません。`;
    if (limitOf(plan.registered, plan.registered.target))
      return `調査や企画などの成果を返します。作業対象 ${plan.registered.target} は今は読むだけで、コードを変える依頼には使えません。`;
    return `${reading}開発すると決まっているなら、種類で「${modeLabels.plan}」を選んでください。自動で選ぶと提案までで終わり、開発には新しい依頼が必要です。`;
  }
  if (plan.notes && plan.registered)
    return '依頼文・規約・資料だけを使い、コードは取得しません。開発に進むときは、できた成果から作業対象を選んで依頼します。';
  if (plan.notes) return '依頼文と資料だけを使います。コードは変更できません。';
  return modeNotes[plan.mode];
}

export const callsAgent = (plan: Plan): boolean => !plan.preparing && plan.mode !== 'inspect';

/** この依頼を受け取り得る AI。AI を呼び出さない種類と、デモ応答だけで動く依頼では空文字列。 */
export function sendNote({ recipients }: Pick<Catalog, 'recipients'>, plan: Plan): string {
  if (!plan.project || !callsAgent(plan)) return '';
  const note = recipientNote(plan.registered ? plan.registered.recipients : recipients);
  if (!note || plan.demo === 'none') return note;
  // 登録したプロジェクトの基本の作業環境は、実際の AI を使うことがある。指定した作業環境だけで動くなら使わない。
  if (plan.demo === 'all' && (!plan.registered || plan.environment)) return '';
  return `デモ応答で動く場合を除き、${note}`;
}

/** 受付後にコードを変え得る種類か。登録したプロジェクトの相談は提案までで終わるので、含めない。 */
export const changesCode = (plan: Plan): boolean =>
  development.includes(plan.mode) || (plan.mode === 'ask' && !plan.registered && !plan.notes);

/** デモ応答だけで動く依頼の説明。GitHub につながる開発でも、PR が自動でできるとは思わせない。 */
export function demoNote(plan: Plan): string {
  if (plan.demo !== 'all') return '';
  const publishing = plan.github && changesCode(plan) ? 'ドラフト PR は自動では作成しません。' : '';
  return `実行先か作業環境がデモ応答を使います。在庫表示のサンプルだけを対象にします。${publishing}`;
}

/**
 * 差分を承認する前に GitHub へ書き込む依頼なら、送る前に作成先と承認の場所を示す。
 * 作業対象が決まらない間も、書き込む対象が候補にあれば、その名前を挙げて知らせる。
 */
export function draftNote(catalog: Pick<Catalog, 'projects'>, plan: Plan): string {
  if (!changesCode(plan) || plan.demo === 'all') return '';
  // 受付時に作業環境が決まらず、選ぶ担当か候補の 1 つでもデモ用なら、サーバーは自動で作らない。
  const except =
    plan.demo === 'some'
      ? 'ただし、作業環境の候補か選択にデモ応答を使うものがあり、自動では作成しないことがあります。作業環境を指定すると、ここで確かめられます。'
      : '';
  const steps = (place: string) =>
    `検証と内部の判断に合格すると、差分の承認を待たずに${place}ドラフト PR を自動で作成します。差分の承認は、GitHub でその PR をマージして行います。${except}`;
  if (!plan.registered) {
    const p: CatalogProject | undefined = catalog.projects[plan.project];
    return p?.pr_first ? `コードを変更した場合は、${steps(` ${p.github} に`)}` : '';
  }
  const { drafts, target, usable } = plan.registered;
  if (target) {
    const repository = lookup(drafts, target);
    return repository ? steps(` ${repository} に`) : '';
  }
  const names = usable.filter((name) => lookup(drafts, name));
  if (!names.length) return '';
  return `作業対象が決まっていません。GitHub の作業対象（${names.join('、')}）に決まると、${steps('')}`;
}

export function backendLabel(catalog: Catalog, name: string): string {
  const raw = catalog.backends[name]?.kind ?? '';
  const kind = lookup(backendKinds, raw) ?? raw;
  return !kind || name.toLowerCase() === kind.toLowerCase() ? kind || name : `${name} · ${kind}`;
}

/** 変更できる範囲と、実行先へ渡す範囲の説明。 */
export function scopeNote(catalog: Catalog, plan: Plan): string {
  if (plan.notes) return 'Git リポジトリの読み込みと検証コマンドの実行はありません。';
  if (plan.registered) {
    const { scope, sources, target } = plan.registered;
    if (!target) return '作業対象が決まると、取得する範囲と変更できる範囲を確認できます。';
    // 変更範囲だけを示すと、AI に渡る範囲もそこまでだと誤解される。
    const place = (paths: string[]) => (paths.length ? ` ${paths.join('、')} ` : 'リポジトリ全体');
    return `作業対象 ${target} の取得範囲は${place(sources)}です。変更範囲は${place(scope)}です。`;
  }
  const p: CatalogProject | undefined = catalog.projects[plan.project];
  if (!p) return '';
  const remote = p.source === 'github';
  const limits: string[] = [];
  if (p.max_files) limits.push(`${p.max_files} ファイル`);
  if (p.max_lines) limits.push(`追加と削除の合計 ${p.max_lines} 行`);
  const notes = [
    limits.length ? `変更の上限は ${limits.join('、')}です。` : 'ファイル数や行数だけで変更を止めません。',
  ];
  if (remote) notes.push('実行環境が GitHub から取得します。');
  if (p.source_paths?.length)
    notes.push(`${remote ? '取得対象' : '送信対象'}は ${p.source_paths.join('、')} です。`);
  if (p.allowed_paths?.length) notes.push(`変更範囲は ${p.allowed_paths.join('、')} です。`);
  return notes.join('');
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

/** 今の内容を確認できていなければ、その理由を返す。 */
function checkPreview({ preview, unready }: RegisteredPlan): Problem | null {
  if (!preview)
    return {
      field: 'project',
      message: 'プロジェクトの今の内容を確認できてから依頼してください。入力した内容は残っています。',
      unchecked: true,
    };
  if (unready)
    return {
      field: 'project',
      message: `規約を読めないため、まだ依頼できません。${unready}`,
      unchecked: true,
    };
  return null;
}

/** 対象を黙って決めずに、選び直す欄と理由を返す。 */
function checkTarget(draft: Draft, plan: Plan, registered: RegisteredPlan): Problem | null {
  const { repositories, target, usable } = registered;
  if (plan.issue) {
    const link = readIssueUrl(draft.issue);
    if (!link)
      return {
        field: 'issue',
        message:
          'Issue の URL を https://github.com/所有者/リポジトリ/issues/番号 の形で入力してください。番号の後ろは含めません。',
      };
    if (!Object.values(repositories).includes(link.github))
      return {
        field: 'issue',
        message: `この Issue のリポジトリに合う、使える作業対象がありません。読み込めるのは ${plan.github} の Issue です。`,
      };
    if (!target)
      return { field: 'target', message: 'この Issue に合う作業対象を 1 つに決められません。選んでください。' };
    if (repositories[target] !== link.github)
      return {
        field: 'target',
        message: `作業対象 ${target} は、この Issue とは別のリポジトリです。どちらかを直してください。`,
      };
    return null;
  }
  if (target || !needsCode(plan.mode)) return null;
  return {
    field: usable.length ? 'target' : 'mode',
    message: usable.length
      ? '作業対象を選んでください。複数の候補から自動では決めません。'
      : 'このプロジェクトには、今使える作業対象がありません。調査や企画を選ぶか、対象の定義を直してもらってください。',
  };
}

/** 画面だけで分かる不足を、送る前に返す。権限や範囲はサーバーが判断する。 */
export function check(draft: Draft, plan: Plan): Problem | null {
  if (!plan.project) {
    if (!plan.projects.length)
      return {
        field: 'project',
        message:
          '今は依頼できるプロジェクトがありません。運用者に登録を確認してください。入力した内容は残っています。',
      };
    // 成果を引き継ぐときは、プロジェクトを選ぶ欄を使えない。
    const unchosen = !draft.project && !draft.refs.length;
    return {
      field: 'project',
      message: unchosen ? '依頼するプロジェクトを選んでください。' : '対象のプロジェクトを確認してください。',
    };
  }
  const unchecked = plan.registered ? checkPreview(plan.registered) : null;
  if (unchecked) return unchecked;
  const lost = lostChoice(plan);
  if (lost) {
    const { field, label, name } = lost;
    const limit = plan.registered && field === 'target' ? limitOf(plan.registered, name) : '';
    const message = limit
      ? `作業対象 ${name} は、今は相談や調査だけに使えます。種類か作業対象を選び直してください。${limit}`
      : `選んでいた${label} ${name} は、今は使えません。選び直してください。`;
    return { field, message };
  }
  if (plan.registered?.unfit)
    return {
      field: 'backend',
      message: `実行先 ${plan.registered.unfit} には、使うスキルの補助ファイルを渡せません。別の実行先を選んでください。`,
    };
  const found = plan.registered ? checkTarget(draft, plan, plan.registered) : null;
  if (found) return found;
  if (plan.preparing) return null;
  if (!plan.notes && split(draft.paths).length > 64)
    return { field: 'paths', message: '変更可能なパスは 64 件以内で入力してください。' };
  if (plan.issue) {
    if (plan.registered) return null;
    const text = draft.issue.trim();
    const valid = /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 2147483647;
    return valid ? null : { field: 'issue', message: 'Issue 番号を半角の数字で入力してください。' };
  }
  const title = titleOf(draft);
  if (!title) return { field: 'request', message: '依頼の内容を入力してください。' };
  if (size(draft.request.trim()) > 16000)
    return { field: 'request', message: '依頼の内容は 16,000 文字以内で入力してください。' };
  if (size(title) > 180) return { field: 'title', message: 'タイトルは 180 文字以内で入力してください。' };
  const criteria = split(draft.criteria);
  if (plan.mode === 'quick' && !criteria.length)
    return { field: 'criteria', message: '直接実装には受け入れ条件が 1 件以上必要です。' };
  if (criteria.length > 5) return { field: 'criteria', message: '受け入れ条件は 5 件以内で入力してください。' };
  if (new Set(criteria).size !== criteria.length || criteria.some((item) => size(item) > 140))
    return { field: 'criteria', message: '受け入れ条件は、重複のない 140 文字以内の文にしてください。' };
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
    const { source, backends, environments } = catalog.projects[project];
    const backend = backends?.find((name) => demoOf(catalog, name, environments) === 'all');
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
  return rows.find((row) => row.id === owner)?.title ?? '参照資料';
}

/** 固定した版を見分ける、短い識別番号と版番号。長い題名と一緒に省かれないよう、題名とは分けて示せる。 */
export function editionOfRef(ref: string): string {
  const [owner, edition] = ownerAndEdition(ref);
  return `${owner.slice(0, 8)} · r${edition}`;
}

export function describeRef(rows: TaskRow[], ref: string): string {
  return `${titleOfRef(rows, ref)} · ${editionOfRef(ref)}`;
}

export function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : '操作に失敗しました。状態を確認してください。';
}

/**
 * サーバーか手前の入口が受け付けなかったか。応答がないときと 5xx は、登録済みの可能性がある。
 * 送り直しへの断りからは、先の送信が登録されなかったとは分からない。その区別は控えの側で行う。
 */
export function isRefused(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/**
 * 見せたプロジェクトの内容が古い可能性がある断り。対象の改名、削除、許可の取消しは 400 で届き、
 * 入力の誤りと区別できないので、どちらも今の内容を読み直す。依頼は自動で送り直さない。
 */
export function needsReread(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 400 || error.status === 409);
}

/**
 * 断られた理由が、確認した内容の更新だけか。API は理由を文でしか返さないので、サーバーの文で見分ける。
 * 文が変わって見分けられなければ、変更点の案内と重なっても、エラーを隠さず残す。
 */
export function isOutdated(error: unknown): boolean {
  // 規約の指定への断りは、直接書いたものから Git での登録に替わったときに届く。読み直すと、規約の欄はなくなる。
  const updated =
    /確認した後に更新されました|規約の指定を外してから依頼してください|^指定した対象は .+ にありません/;
  return needsReread(error) && updated.test(messageOf(error));
}
