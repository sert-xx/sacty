import { ApiError } from '@/lib/api';
import { lookup } from '@/lib/lookup';
import type {
  Catalog,
  CatalogBackend,
  CatalogProject,
  Lens,
  NewTaskInput,
  TaskMode,
  TaskRow,
} from '@/lib/types';

/** 入力中の内容。空の選択は「設定の既定値に従う」を表す。選択欄の値は settle で候補に照らす。 */
export interface Draft {
  project: string;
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
  context: string;
  backends: string[];
  backend: string;
  environments: string[];
  environment: string;
  github: string;
  notes: boolean;
  preparing: boolean;
  issue: boolean;
  demo: boolean;
}

export type FieldName = 'project' | 'request' | 'title' | 'criteria' | 'issue' | 'paths';

export interface Problem {
  field?: FieldName;
  message: string;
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

const modeNotes: Record<TaskMode, string> = {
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

/** 書いた文章は残し、プロジェクトごとに意味が変わる選択だけを既定に戻す。 */
export function changeProject(draft: Draft, project: string): Draft {
  return { ...draft, project, context: '', backend: '', environment: '', refs: [] };
}

function choose(value: string, list: string[], fallback = ''): string {
  if (list.includes(value)) return value;
  return list.includes(fallback) ? fallback : (list[0] ?? '');
}

/**
 * 入力を現在の設定に照らす。fixed は参照元で決まるプロジェクトで、確認中は空文字列。
 * 指定したプロジェクトが設定にないときは、別のものへ黙って切り替えず空にする。
 */
export function settle(catalog: Catalog, draft: Draft, fixed?: string): Plan {
  const projects = Object.keys(catalog.projects).sort();
  const wanted = fixed ?? (draft.project || (projects[0] ?? ''));
  const project = projects.includes(wanted) ? wanted : '';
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
  const automatic = environments.length > 0 && !contexts.includes(draft.context);
  const backend = choose(draft.backend, backends, catalog.backend);
  return {
    projects,
    project,
    modes,
    mode,
    contexts,
    context: automatic ? '' : choose(draft.context, contexts, catalog.context),
    backends,
    backend,
    environments,
    environment: environments.includes(draft.environment) ? draft.environment : '',
    github,
    notes,
    preparing,
    issue: draft.source === 'issue' && github !== '' && !preparing,
    demo: Boolean(catalog.backends[backend]?.demo),
  };
}

export function modeNote(plan: Plan): string {
  if (plan.notes) return '依頼文と資料だけを使います。コードは変更できません。';
  return modeNotes[plan.mode];
}

export function backendLabel(catalog: Catalog, name: string): string {
  const raw = catalog.backends[name]?.kind ?? '';
  const kind = lookup(backendKinds, raw) ?? raw;
  return !kind || name.toLowerCase() === kind.toLowerCase() ? kind || name : `${name} · ${kind}`;
}

/** 変更できる範囲と、実行先へ渡す範囲の説明。 */
export function scopeNote(catalog: Catalog, plan: Plan): string {
  if (plan.notes) return 'Git リポジトリの読み込みと検証コマンドの実行はありません。';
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

/** 画面だけで分かる不足を、送る前に返す。権限や範囲はサーバーが判断する。 */
export function check(draft: Draft, plan: Plan): Problem | null {
  if (!plan.project) return { field: 'project', message: '対象のプロジェクトを確認してください。' };
  if (plan.preparing) return null;
  if (!plan.notes && split(draft.paths).length > 64)
    return { field: 'paths', message: '変更可能なパスは 64 件以内で入力してください。' };
  if (plan.issue) {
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
  const input: NewTaskInput = {
    project: plan.project,
    mode: plan.mode,
    context: plan.context,
    backend: plan.backend,
  };
  if (plan.environment) input.environment = plan.environment;
  if (!catalog.orchestrator) input.lenses = ['acceptance', ...draft.lenses];
  if (plan.preparing) return { ...input, title: '実装前の作業環境を確認' };
  if (catalog.orchestrator && draft.refs.length) input.from = draft.refs;
  if (!plan.notes) input.allowed_paths = split(draft.paths);
  if (plan.issue) return { ...input, issue: Number(draft.issue.trim()) };
  return {
    ...input,
    title: titleOf(draft),
    request: draft.request.trim(),
    criteria: split(draft.criteria),
  };
}

/** デモ応答の実行先を使えるプロジェクトがあるときだけ、在庫表示の見本を返す。 */
export function sample(catalog: Catalog): Draft | null {
  for (const project of Object.keys(catalog.projects).sort()) {
    const { source, backends } = catalog.projects[project];
    const backend = backends?.find((name) => catalog.backends[name]?.demo);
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

export function describeRef(rows: TaskRow[], ref: string): string {
  const [owner, edition] = ownerAndEdition(ref);
  const title = rows.find((row) => row.id === owner)?.title ?? '参照資料';
  return `${title} · ${owner.slice(0, 8)} · r${edition}`;
}

export function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : '操作に失敗しました。状態を確認してください。';
}

/**
 * 応答を確認できなかった依頼は、同じ key で送り直して二重の登録を防ぐ。
 * 409 はサーバーが登録を断った結果なので、次に送る内容は別の依頼として扱う。
 */
export function needsNewKey(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}
