import { skillProject } from '@sacty/config/context';
import type {
  Bundle,
  ContextVersion,
  Material,
  ProviderName,
  UnavailableFeature,
  UnenforceableDenial,
} from '@sacty/contracts/config';
import type {
  ContextMaterial,
  ContextRecord,
  DecisionChanges,
  ItemUse,
  LayerItem,
} from '@sacty/contracts/task';

import { row, shortDigest } from '../extra/output.js';
import { brief } from './labels.js';

/** What a person can check about guidance without reading its text. */
export interface GuidanceSummary {
  digest: string;
  versions: ContextVersion[];
  record?: ContextRecord;
  rules: number;
  skills: string[];
  /** The number of prohibitions by the CLI that they bind. Their text can name what should stay private. */
  denials: Partial<Record<ProviderName, number>>;
  /** Why no work can start with a CLI. */
  blocked: UnenforceableDenial[];
  unavailable: UnavailableFeature[];
}

/** The entries of each kind in an overview. The full list has its own command. */
const maxOverview = 5;

const cliNames: Readonly<Record<ProviderName, string>> = { claude: 'Claude Code', codex: 'Codex' };

const useNames: Readonly<Record<ItemUse, string>> = {
  adopted: '採用',
  replaced: '後の層にある同じ名前のものを使用',
  removed: '後の層が除外',
  refused: '前の層が名前を保護しているため不採用',
  shadowed: '同じ層の別のファイルを優先',
};

const featureNames: Readonly<Record<UnavailableFeature['kind'], string>> = {
  mcp: 'MCP',
  platform: '外部サービスとの連携',
  image: 'イメージの構築',
};

/** A prohibition can keep a script from starting, but it never reaches what the script does. */
const scriptNote =
  '禁止の内容によっては起動しません。起動後の操作と通信は禁止の設定では止まらないため、信頼できる規約だけを使ってください';

export function summarize(material: ContextMaterial): GuidanceSummary {
  const { digest, record, stages, versions } = material;
  const denials: GuidanceSummary['denials'] = {};
  const blocked: UnenforceableDenial[] = [];
  for (const denial of collect(stages, (stage) => stage.denials)) {
    if ('unenforceable' in denial) blocked.push(denial);
    else denials[denial.provider] = (denials[denial.provider] ?? 0) + 1;
  }
  const summary: GuidanceSummary = {
    digest,
    versions,
    rules: collect(stages, (stage) => stage.rules).length,
    skills: collect(stages, (stage) => Object.keys(stage.skills)).sort(),
    denials,
    blocked,
    unavailable: collect(stages, (stage) => stage.unavailable),
  };
  if (record !== undefined) summary.record = record;
  return summary;
}

/** The layers from the outermost parent to the project, and what became of their content. */
export function overviewLines(material: ContextMaterial): string[] {
  const layers = material.versions.map((version, i) => {
    const { commit, name } = version;
    const edition = commit === '' ? uncommitted(version) : shortDigest(commit);
    return row(`  層 ${i + 1}`, placeOf(version) || name, edition);
  });
  return [...layers, ...compositionLines(summarize(material), maxOverview)];
}

/** The versions, the composition and the decisions of a task or of a new request. */
export function guidanceLines(material: ContextMaterial, title = '依頼に固定した規約'): string[] {
  const { digest, record, stages, versions } = material;
  const lines = [row(title, digest), ...versions.flatMap(versionLines)];
  if (record !== undefined) lines.push(...compositionLines(summarize(material), Infinity));
  // The same decision can apply to several stages.
  const decisions = new Map<string, string>();
  for (const stage of Object.values(stages)) {
    for (const item of Object.values(stage?.knowledge ?? {})) {
      if (skillProject(item) !== undefined) decisions.set(item.source, item.text);
    }
  }
  // Only the other format can have any.
  if (decisions.size === 0 && record !== undefined) return lines;
  if (decisions.size === 0) return [...lines, 'この版にプロジェクトの決定はありません。'];
  lines.push('参照できるプロジェクトの決定です。個々の判断に使用したかは示しません。');
  const sorted = [...decisions].sort(([a], [b]) => (a < b ? -1 : 1));
  return [...lines, ...sorted.flatMap(([source, text]) => ['', source, text])];
}

export function changeLines({ added = [], changed = [], removed = [] }: DecisionChanges): string[] {
  if (added.length + changed.length + removed.length === 0) {
    return ['受付時と現在の設定で参照できるプロジェクトの決定に差はありません。'];
  }
  return [
    'この依頼は受付時の版を維持します。必要に応じて条件を訂正するか、新しく依頼してください。',
    ...changed.map((source) => row('変更', source)),
    ...removed.map((source) => row('現在は対象外', source)),
    ...added.map((source) => row('追加', source)),
  ];
}

function versionLines(version: ContextVersion): string[] {
  const { commit, name, ref, stage, submodules = [] } = version;
  const place = placeOf(version);
  const scope = `適用先は${stage === undefined ? '全工程' : `${stage} のみ`}`;
  return [
    place === '' ? row(`層 ${name}`, scope) : row(`層 ${name}`, place, scope),
    commit === ''
      ? row('  版', uncommitted(version))
      : row('  Git の版', ref === '' || ref === commit ? commit : `${ref} → ${commit}`),
    ...submodules.map((inner) => row('  サブモジュール', inner.path, `${inner.url}@${inner.commit}`)),
  ];
}

/** Where a layer is. Empty if its name already tells that. */
function placeOf({ directory, github, name, origin, url }: ContextVersion): string {
  if (origin === 'builtin' || origin === 'local') return '';
  if (url !== undefined && name.startsWith(url)) return '';
  return [github ?? url, directory].filter((part) => part).join('/');
}

/** Only the digest identifies a layer that comes from no commit. */
function uncommitted({ digest, origin }: ContextVersion): string {
  return `${origin === 'builtin' ? 'Sacty v2 に付属' : '読み取った時の内容'}（${shortDigest(digest)}）`;
}

function compositionLines(summary: GuidanceSummary, limit: number): string[] {
  const { blocked, denials, record, rules, skills, unavailable } = summary;
  const items = record?.items ?? [];
  const kept = items.filter(({ locked, use }) => locked === true && use === 'adopted');
  const reserved = items.filter(reserves);
  const scripts = record?.scripts ?? [];
  const names = skills.length === 0 ? '' : `（${brief(skills.join('、'))}）`;
  const lines = [row('採用', `規約 ${rules} 件`, `スキル ${skills.length} 件${names}`)];
  if (scripts.length > 0) lines.push(row('スキルのスクリプト', `${scripts.length} 件が起動の対象`, scriptNote));
  const unused = items.filter((item) => item.use !== 'adopted' && !reserves(item));
  lines.push(
    ...limited(kept, limit, (item) => row('保護', ...protectionCells(item))),
    ...limited(reserved, limit, (item) =>
      row('保護した名前', ...protectionCells(item), '使うスキルがなく、後の層の定義も使いません'),
    ),
    ...limited(unused, limit, ({ by, name, source, use }) => {
      const cells = name === undefined ? [source] : [name, source];
      return row('不採用', ...cells, by === undefined ? useNames[use] : `${useNames[use]}（${by}）`);
    }),
    ...limited(record?.warnings ?? [], limit, ({ message, source }) => row('注意', source, message)),
  );
  const bound = (['claude', 'codex'] as const)
    .filter((provider) => denials[provider] !== undefined)
    .map((provider) => `${cliNames[provider]} ${denials[provider] ?? 0} 件`);
  if (bound.length > 0) lines.push(row('禁止の設定', bound.join(' / '), '内容は規約の取得元で確認'));
  lines.push(
    // Each of them stops work, so none is left out.
    ...blocked.map(({ provider, source, unenforceable }) =>
      row(`${cliNames[provider]} では実行できません`, source, unenforceable),
    ),
    ...limited(unavailable, limit, ({ kind, name, source }) => {
      const feature = name === undefined ? featureNames[kind] : `${featureNames[kind]} ${name}`;
      return row('使えない機能', feature, source);
    }),
  );
  return lines;
}

/** Whether the item only protects a name. A definition that a protection stops is refused, but not locked. */
function reserves({ locked, use }: LayerItem): boolean {
  return use === 'refused' && locked === true;
}

/** Earlier records do not name the layer that protects a skill in use. */
function protectionCells({ by, name, source }: LayerItem): string[] {
  return [name ?? source, ...(by === undefined ? [] : [`保護した層 ${by}`])];
}

function limited<T>(entries: readonly T[], limit: number, describe: (entry: T) => string): string[] {
  const lines = entries.slice(0, limit).map((entry) => describe(entry));
  return entries.length > limit ? [...lines, `  ほか ${entries.length - limit} 件`] : lines;
}

/** Every different entry once, because the same guidance often applies to several stages. */
function collect<T>(stages: Bundle, select: (material: Material) => readonly T[] | undefined): T[] {
  const found = new Map<string, T>();
  for (const material of Object.values(stages)) {
    if (material === undefined) continue;
    for (const entry of select(material) ?? []) found.set(JSON.stringify(entry), entry);
  }
  return [...found.values()];
}
