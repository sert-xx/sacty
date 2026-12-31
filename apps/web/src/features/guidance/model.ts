// 規約の採用結果の表示で使う、画面に依存しない処理。依頼前の確認と、受付時に固定した内容の両方で使う。
import { read, say, text, type Text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { providerName } from '@/lib/recipients';
import type {
  ContextItem,
  ContextMaterial,
  ContextRecord,
  ContextVersion,
  ItemUse,
  Stage,
  StageMaterial,
  UnavailableFeature,
} from '@/lib/types';

type LayerItem = ContextRecord['items'][number];
type Denial = NonNullable<StageMaterial['denials']>[number];

const exclusions: Record<Exclude<ItemUse, 'adopted'>, Text> = {
  replaced: text(
    '後の層にある同じ名前の定義を使います',
    'A definition with the same name in a later layer is used',
  ),
  removed: text('後の層が取り除いています', 'Removed by a later layer'),
  refused: text(
    '前の層が保護している名前なので、置き換えません',
    'Not replaced, because an earlier layer protects this name',
  ),
  shadowed: text('同じ層にある別の定義を優先します', 'Another definition in the same layer takes precedence'),
};
const notUsed = text('使いません', 'Not used');

const features: Record<UnavailableFeature['kind'], Text> = {
  mcp: text('外部ツールの接続', 'external tool connection'),
  platform: text('外部環境の接続', 'external environment connection'),
  image: text('イメージの定義', 'image definition'),
};

export interface Guidance {
  rules: number;
  skills: number;
  adopted: LayerItem[];
  excluded: { item: LayerItem; reason: string }[];
  /** 使うスキルがないまま保護された名前。使わなかった定義ではないので、excluded に数えない。 */
  reserved: LayerItem[];
  warnings: ContextRecord['warnings'];
  unavailable: { label: string; source: string }[];
  /** 再現できない禁止。その担当を使う工程は始まらない。 */
  blocked: { provider: string; reason: string; source: string }[];
  /** 担当に守らせる禁止の件数。規則とコマンドの中身は示さない。 */
  denials: { provider: string; source: string; count: number }[];
  files: number;
  scripts: number;
}

/** 保護に当たって使わない定義も refused になるが、それ自体は保護されていない。 */
const reserves = ({ locked, use }: LayerItem): boolean => use === 'refused' && locked === true;

/**
 * 採用の記録がない形式では null を返す。記録がないことから、除外がないとは言えない。
 * 文は呼んだときの言語になるので、結果を覚えておかずに描画のたびに呼ぶ。
 */
export function describeGuidance({ record, stages }: ContextMaterial): Guidance | null {
  if (!record) return null;
  const materials = Object.values(stages ?? {});
  const denials = distinct(materials.flatMap((material) => material.denials ?? []));
  const adopted = record.items.filter((item) => item.use === 'adopted');
  return {
    rules: adopted.filter((item) => item.kind === 'rule').length,
    skills: adopted.filter((item) => item.kind === 'skill').length,
    adopted,
    excluded: record.items
      .filter((item) => item.use !== 'adopted' && !reserves(item))
      .map((item) => ({ item, reason: read(lookup(exclusions, item.use) ?? notUsed) })),
    reserved: record.items.filter(reserves),
    warnings: record.warnings,
    unavailable: distinct(materials.flatMap((material) => material.unavailable ?? [])).map(
      ({ kind, name, source }) => ({ label: featureLabel(kind, name), source }),
    ),
    blocked: denials.flatMap((denial) =>
      'unenforceable' in denial
        ? [{ provider: providerName(denial.provider), reason: denial.unenforceable, source: denial.source }]
        : [],
    ),
    denials: countDenials(denials.filter((denial) => !('unenforceable' in denial))),
    files: Object.keys(record.files ?? {}).length,
    scripts: record.scripts?.length ?? 0,
  };
}

function featureLabel(kind: UnavailableFeature['kind'], name: string | undefined): string {
  const feature = read(lookup(features, kind) ?? kind);
  return say(
    `${name ?? '名前を読めない定義'}（${feature}）`,
    `${name ?? 'Definition with an unreadable name'} (${feature})`,
  );
}

function countDenials(denials: Denial[]): Guidance['denials'] {
  const counts = new Map<string, Guidance['denials'][number]>();
  for (const denial of denials) {
    const key = JSON.stringify([denial.provider, denial.source]);
    const known = counts.get(key);
    if (known) known.count += 1;
    else counts.set(key, { provider: providerName(denial.provider), source: denial.source, count: 1 });
  }
  return [...counts.values()];
}

/** どの工程にも同じ内容が入るので、重なりを除いて 1 回だけ示す。 */
function distinct<T>(values: T[]): T[] {
  return [...new Map(values.map((value) => [JSON.stringify(value), value])).values()];
}

export interface StageGroup {
  /** 工程の名前。渡した順に並ぶ。 */
  labels: string[];
  content: StageMaterial;
}

/** 本文が同じ工程をまとめ、同じ規約を工程の数だけ読ませない。 */
export function groupStages({ stages }: ContextMaterial, names: [Stage, string][]): StageGroup[] {
  const groups = new Map<string, StageGroup>();
  for (const [stage, label] of names) {
    const content = stages?.[stage];
    if (!content) continue;
    const { knowledge, references, rules, skills } = content;
    const key = JSON.stringify([rules, skills, knowledge, references]);
    const known = groups.get(key);
    if (known) known.labels.push(label);
    else groups.set(key, { labels: [label], content });
  }
  return [...groups.values()];
}

export function itemLabel({ kind, name, source }: LayerItem): string {
  if (kind !== 'skill') return say('規約', 'Rule');
  return say(`スキル ${name ?? source}`, `Skill ${name ?? source}`);
}

/** 英語の件数。日本語は「件」で足りるので、英語の文の中でだけ使う。 */
export const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

type Place = Pick<ContextVersion, 'origin' | 'url' | 'github' | 'ref' | 'directory'>;

/** 層の取得元。手元のフォルダーは、場所を示さずに種類だけを伝える。 */
export function layerPlace(layer: Place): string {
  if (layer.origin === 'builtin') return say('Sacty に同梱', 'Included with Sacty');
  const source =
    layer.origin === 'local'
      ? say('運用者が許可したフォルダー', 'Folder allowed by the operator')
      : layer.url || layer.github || say('ローカル Git', 'Local Git');
  return [source, layer.ref, layer.directory || '/'].filter(Boolean).join(' · ');
}

/** 登録したプロジェクトの規約がどこで決まるか。規約を読めないときは、どちらとも断定しない。 */
export function guidanceOrigin(material: Pick<ContextMaterial, 'versions'> | undefined): string {
  if (!material) {
    return say(
      'プロジェクトの定義は、登録した Git から読みます',
      'The project definition is read from the registered Git repository',
    );
  }
  // Git の規約は手元を継承できないので、手元の層が 1 つでもあれば、起点も手元にある。
  return material.versions?.some(({ origin }) => origin === 'local')
    ? say(
        '規約は、運用者が指定した制御側のフォルダーから読みます。ほかの定義は、登録した Git で決まります',
        'Rules are read from a folder on the control host chosen by the operator. Other definitions come from the registered Git repository',
      )
    : say(
        '規約は、登録した Git の定義で決まります',
        'Rules are set by the definition in the registered Git repository',
      );
}

/** 補助ファイルと一緒に渡すスキルは、応答に本文がない。空の本文として見せない。 */
export function skillText({ description, packed, text }: ContextItem): string {
  if (!packed) return text;
  const note = say(
    '補助ファイルと一緒に作業環境へ渡します。本文は取得元の Git かフォルダーで確認できます。',
    'Passed to the environment together with its supporting files. You can read the full text in the source Git repository or folder.',
  );
  return description ? `${description}\n${note}` : note;
}
