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
import { cliNames } from '@sacty/domain/switching';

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

/** Entries of one kind, such as everything that a layer protects. */
interface Group {
  label: string;
  entries: { name: string; cells: string[] }[];
}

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

/**
 * The layers from the outermost parent to the project, and what became of their
 * content in one line for each kind. The full list has its own command.
 */
export function overviewLines(material: ContextMaterial): string[] {
  const layers = material.versions.map((version, i) => {
    const { commit, name } = version;
    const edition = commit === '' ? uncommitted(version) : shortDigest(commit);
    return row(`  層 ${i + 1}`, placeOf(version) || name, edition);
  });
  return [...layers, ...compositionLines(summarize(material), countLines)];
}

/**
 * The guidance that a task holds. Until its environment is chosen, that can be the one of the
 * first candidate, and the material does not tell the stage. Only the layers of a registered
 * project name their origin, and its guidance never depends on the choice.
 */
export function taskGuidanceLines(id: string, material: ContextMaterial): string[] {
  if (material.versions.some(({ origin }) => origin !== undefined)) {
    return guidanceLines(material, '依頼に固定した規約');
  }
  const note = `作業環境が未選択の依頼では、先頭の候補の仮の規約です。未選択かどうかは show ${id} で確認できます。`;
  return guidanceLines(material, '依頼の規約', [note]);
}

/** The versions, the composition and the decisions of a task or of a new request. */
export function guidanceLines(
  material: ContextMaterial,
  title: string,
  notes: readonly string[] = [],
): string[] {
  const { digest, record, stages, versions } = material;
  const lines = [row(title, digest), ...notes, ...versions.flatMap(versionLines)];
  if (record !== undefined) lines.push(...compositionLines(summarize(material), entryLines));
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
  return `${origin === 'builtin' ? 'Sacty に付属' : '読み取った時の内容'}（${shortDigest(digest)}）`;
}

function compositionLines(summary: GuidanceSummary, show: (group: Group) => string[]): string[] {
  const { blocked, denials, record, rules, skills, unavailable } = summary;
  const items = record?.items ?? [];
  const kept = items.filter(({ locked, use }) => locked === true && use === 'adopted');
  const reserved = items.filter(reserves);
  const scripts = record?.scripts ?? [];
  const names = skills.length === 0 ? '' : `（${brief(skills.join('、'))}）`;
  const lines = [row('採用', `規約 ${rules} 件`, `スキル ${skills.length} 件${names}`)];
  if (scripts.length > 0) lines.push(row('スキルのスクリプト', `${scripts.length} 件が起動の対象`, scriptNote));
  const unused = items.filter((item) => item.use !== 'adopted' && !reserves(item));
  const nameOf = ({ name, source }: LayerItem): string => name ?? source;
  const groups: Group[] = [
    { label: '保護', entries: kept.map((item) => ({ name: nameOf(item), cells: protectionCells(item) })) },
    {
      label: '保護した名前',
      entries: reserved.map((item) => ({
        name: nameOf(item),
        cells: [...protectionCells(item), '使うスキルがなく、後の層の定義も使いません'],
      })),
    },
    {
      label: '不採用',
      entries: unused.map((item) => {
        const { by, name, source, use } = item;
        const reason = by === undefined ? useNames[use] : `${useNames[use]}（${by}）`;
        return { name: nameOf(item), cells: [...(name === undefined ? [] : [name]), source, reason] };
      }),
    },
    {
      label: '規約の注意',
      entries: (record?.warnings ?? []).map(({ message, source }) => ({ name: '', cells: [source, message] })),
    },
  ];
  lines.push(...groups.flatMap(show));
  const bound = (['claude', 'codex'] as const)
    .filter((provider) => denials[provider] !== undefined)
    .map((provider) => `${cliNames[provider]} ${denials[provider] ?? 0} 件`);
  if (bound.length > 0) lines.push(row('禁止の設定', bound.join(' / '), '内容は規約の取得元で確認'));
  lines.push(
    // Each of them stops work, so none is left out.
    ...blocked.map(({ provider, source, unenforceable }) =>
      row(`${cliNames[provider]} では実行できません`, source, unenforceable),
    ),
    ...show({
      label: '使えない機能',
      entries: unavailable.map(({ kind, name, source }) => {
        const feature = name === undefined ? featureNames[kind] : `${featureNames[kind]} ${name}`;
        return { name: feature, cells: [feature, source] };
      }),
    }),
  );
  return lines;
}

function entryLines({ entries, label }: Group): string[] {
  return entries.map(({ cells }) => row(label, ...cells));
}

/** Entries without a name are only counted. Several layers can define the same name. */
function countLines({ entries, label }: Group): string[] {
  if (entries.length === 0) return [];
  const names = [...new Set(entries.map(({ name }) => name))].filter((name) => name !== '');
  return [row(label, `${entries.length} 件`, ...(names.length === 0 ? [] : [brief(names.join('、'))]))];
}

/** Whether the item only protects a name. A definition that a protection stops is refused, but not locked. */
function reserves({ locked, use }: LayerItem): boolean {
  return use === 'refused' && locked === true;
}

/** Earlier records do not name the layer that protects a skill in use. */
function protectionCells({ by, name, source }: LayerItem): string[] {
  return [name ?? source, ...(by === undefined ? [] : [`保護した層 ${by}`])];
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
