import type { Bundle, ContextVersion, Material, Rule } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import { definitionFiles } from '@sacty/contracts/project';
import type { ContextRecord, ContextWarning, LayerItem } from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';
import { programs } from '@sacty/domain/job/programs';
import { describeFiles, packDigest } from '@sacty/domain/job/source';
import { createFile, lookup } from '@sacty/system/worktree/files';

import { defaultContext } from '../default-context.js';
import { contextStages } from '../load/context.js';
import { readDenials } from './denials.js';
import { featureFiles, readFeatures } from './features.js';
import { decodeFile, LayerError, listed, placeOf, rejectObstacle, shown, textAt } from './layer.js';
import type { Layer } from './layer.js';
import { filesToOpen, layoutOf, marksSkill, packPath, rulesFile, skillFile, usesPath } from './layout.js';
import type { Layout } from './layout.js';
import { manifestFile, readProtection } from './manifest.js';
import type { Protection } from './manifest.js';
import { Registry } from './registry.js';
import { checkDelivery, deliverSkill } from './skills.js';
import type { DeliveredSkill, SkillDefinition } from './skills.js';
import { findUnbundled } from './unbundled.js';
import type { Passage } from './unbundled.js';

/** Changes whenever the same layers could lead to another result. */
export const readerVersion = 1;

/** The size of the rules and skills that may travel with every request, in bytes. */
const maxInline = 256 * 1024;

const noGuidance =
  '読み取れる規約がこの場所にありません。ほかの場所に規約があっても、その規約と禁止は効きません。' +
  `使う場合は、登録した Git の直下の ${definitionFiles.project} の context に、規約の場所と形式を書いて push してください` +
  '（継承した層なら継承する側の extends を、手元の規約なら運用設定の git_access.guidance を直してください）。規約を使わない場合は、このままで構いません';

const defaultLayer: Layer = {
  source: 'sacty-default',
  entries: Object.fromEntries(
    Object.entries(defaultContext).map(([path, text]) => [path, createFile(Buffer.from(text))]),
  ),
};

/** Identifies the layer above all others. It has no commit. */
export const defaultVersion: Readonly<ContextVersion> = Object.freeze({
  name: defaultLayer.source,
  origin: 'builtin',
  ref: '',
  commit: '',
  digest: digest(defaultContext),
});

export interface Composition {
  /** Every stage receives the same guidance. The format has none for a single stage. */
  stages: Bundle;
  record: ContextRecord;
  /** The files that the record describes. Absent if the texts are complete without them. */
  pack?: Files;
}

interface ReadLayer {
  layer: Layer;
  layout: Layout;
  protection: Protection;
}

/**
 * Composes the layers of a sacty-v1 context, from the outermost parent to the
 * project. The default layer is added above them. Whatever cannot be used is
 * either named in a warning or, if the result would be wrong without it, an error.
 */
export function composeSactyV1(layers: readonly Layer[]): Composition {
  const all = [defaultLayer, ...layers].map(readLayer);
  const draft = new Draft();
  for (const layer of all) draft.add(layer);

  const { rules, warnings } = draft;
  const ruleSize = checkRules(rules);
  const skills: DeliveredSkill[] = [];
  const blank = new Set<SkillDefinition['item']>();
  for (const definition of draft.skills.values()) {
    const skill = deliverSkill(definition, warnings);
    if (skill === undefined) blank.add(definition.item);
    else skills.push(skill);
  }
  checkDelivery(skills);
  const { denials, warnings: unusedSettings } = readDenials(all.map(({ layer }) => layer));
  const { unavailable, warnings: unusedFeatures } = readFeatures(all);
  warnings.push(...unusedSettings, ...unusedFeatures, ...missingSkills(rules, skills));

  // Like a blank rule, a blank skill has a warning but nothing that could be adopted.
  const items = draft.itemsWithout(blank);
  const record: ContextRecord = { format: 'sacty-v1', reader: readerVersion, items, warnings };
  const material: Material = { rules, skills: {} };
  if (denials.length > 0) material.denials = denials;
  if (unavailable.length > 0) material.unavailable = unavailable;
  const composition: Composition = { stages: {}, record };

  const packed = needsPack(skills, maxInline - ruleSize);
  for (const { definition, skill, text = '' } of skills) {
    material.skills[definition.name] = packed ? { ...skill, text: '', packed: true } : { ...skill, text };
  }
  if (packed) {
    composition.pack = Object.fromEntries(skills.flatMap((skill) => Object.entries(skill.files)));
    const scripts = programs(composition.pack);
    if (scripts.length > 0) record.scripts = scripts;
    record.files = describeFiles(composition.pack);
    material.pack = packDigest(record.files);
  }
  for (const stage of contextStages) composition.stages[stage] = material;
  return composition;
}

function readLayer(layer: Layer): ReadLayer {
  const paths = Object.keys(layer.entries).filter(usesPath);
  for (const path of paths) {
    const entry = layer.entries[path];
    // The settings of a CLI only stop that CLI, and an unused connection stops nothing.
    const optional = path.split('/')[0] === 'agents' || featureFiles.some((file) => file.path === path);
    // A file without its content only matters if it is adopted, which is not known yet.
    if (typeof entry !== 'string' || entry === 'unread' || entry === 'pointer' || optional) continue;
    rejectObstacle(layer, path, entry);
  }
  return { layer, layout: layoutOf(paths), protection: readProtection(layer) };
}

/**
 * Whether the layer is at this place at all, judged by the names of its files. A
 * misplaced or misnamed skill shows that it is, and has a warning of its own.
 */
function hasGuidance({ entries }: Layer, { misnamedSkills, misplacedSkills }: Layout): boolean {
  if (misnamedSkills.length > 0 || misplacedSkills.length > 0) return true;
  return filesToOpen(Object.keys(entries)).size > 0;
}

/** Collects the rules, which add up, and the skills, which replace each other by name. */
class Draft {
  readonly rules: Rule[] = [];
  readonly skills = new Registry<SkillDefinition>();
  readonly warnings: ContextWarning[] = [];
  readonly #items: LayerItem[] = [];
  /** The items that only tell who protects a name. No skill belongs to them. */
  readonly #protections = new Set<LayerItem>();

  add({ layer, layout, protection }: ReadLayer): void {
    // The only warning about a whole layer. Its source is the name of the layer, without a path.
    const guided = hasGuidance(layer, layout);
    if (!guided) this.#warn(layer.source, noGuidance);
    for (const field of protection.ignored) {
      this.#warn(placeOf(layer, manifestFile), `${field} は使わない項目です。つづりと位置を確認してください`);
    }
    this.#addRules(layer, layout);
    this.#addSkills(layer, layout, protection);
    // Without any guidance, the folders can belong to an application, and one warning is enough.
    if (guided && layout.plainFolders.length > 0) {
      const message = `${skillFile} がないフォルダーは、スキルとして読みません。中のファイルも渡しません（${listed(layout.plainFolders)}）。スキルなら、フォルダーの直下に ${skillFile} を置いてください`;
      this.#warn(placeOf(layer, 'skills'), message);
    }
  }

  /** Leaves out blank skills, and every protection whose layer a skill of the same name already shows. */
  itemsWithout(blank: ReadonlySet<SkillDefinition['item']>): LayerItem[] {
    const items = this.#items.filter((item) => !blank.has(item));
    const shownBySkill = new Set(
      items
        .filter((item) => !this.#protections.has(item) && (item.locked === true || item.use === 'refused'))
        .map(({ name }) => name),
    );
    return items.filter((item) => !this.#protections.has(item) || !shownBySkill.has(item.name));
  }

  #addRules(layer: Layer, { rules, shadowedRules, strayRules }: Layout): void {
    for (const path of rules) {
      const source = placeOf(layer, path);
      const text = textAt(layer, path).trim();
      if (text === '') {
        this.#warn(source, '内容がないため、規約として渡しません');
        continue;
      }
      this.rules.push({ source, text });
      this.#items.push({ kind: 'rule', source, use: 'adopted' });
    }
    for (const path of shadowedRules) {
      const by = placeOf(layer, rulesFile);
      this.#items.push({ kind: 'rule', source: placeOf(layer, path), use: 'shadowed', by });
    }
    if (strayRules.length > 0) {
      const message = `規約として読むのは、直下の .md だけです。次は使いません（${listed(strayRules)}）`;
      this.#warn(placeOf(layer, 'rules'), message);
    }
  }

  #addSkills(layer: Layer, layout: Layout, protection: Protection): void {
    const { skills, duplicates, misnamedSkills, misplacedSkills } = layout;
    for (const name of protection.remove.skills) {
      const owner = this.skills.remove(name, layer.source);
      if (owner !== undefined) {
        const message = `スキル ${shown(name)} は ${owner} が保護しているため、取り除けません`;
        this.#warn(placeOf(layer, manifestFile), message);
      }
    }
    for (const folder of skills) this.#define({ layer, folder });
    for (const { name, path, first } of duplicates) {
      const source = placeOf(layer, `${path}/${skillFile}`);
      const by = placeOf(layer, `${first}/${skillFile}`);
      this.#items.push({ kind: 'skill', name, source, use: 'shadowed', by });
      this.#warn(source, `同じ層に同じ名前のスキルがあるため、先に見つかった ${by} を使います`);
    }
    for (const path of misplacedSkills) {
      const message = marksSkill(path)
        ? `スキルとして読みません。skills/<名前>/${skillFile} に置いてください`
        : '名前に英数字と _ . - 以外があるため、このフォルダーの中のスキルを読みません';
      this.#warn(placeOf(layer, path), message);
    }
    for (const path of misnamedSkills) {
      const message = `ファイル名の大文字と小文字が ${skillFile} と違うため、このフォルダーをスキルとして読みません。${skillFile} に変えてください（Git で管理しているなら git mv を使ってください）`;
      this.#warn(placeOf(layer, path), message);
    }
    for (const name of protection.locked.skills) {
      if (this.skills.protect(name, layer.source)) this.#showProtection(layer, name);
    }
  }

  /** Never adopted, because it would count as a skill. Unlike a refused skill, it is locked itself. */
  #showProtection(layer: Layer, name: string): void {
    const item: LayerItem = {
      kind: 'skill',
      name: shown(name),
      source: placeOf(layer, manifestFile),
      use: 'refused',
      by: layer.source,
      locked: true,
    };
    this.#items.push(item);
    this.#protections.add(item);
  }

  #define({ layer, folder }: Pick<SkillDefinition, 'layer' | 'folder'>): void {
    const { name, path } = folder;
    const source = placeOf(layer, `${path}/${skillFile}`);
    const item: LayerItem = { kind: 'skill', name, source, use: 'adopted' };
    this.#items.push(item);
    const owner = this.skills.define({ name, item, layer, folder });
    if (owner === undefined) return;
    const result = this.skills.has(name)
      ? '上位のスキルを使います'
      : '上位にもこのスキルがないため、どちらも渡りません';
    this.#warn(source, `${owner} が保護している名前のため、使いません。${result}`);
  }

  #warn(source: string, message: string): void {
    this.warnings.push({ source, message });
  }
}

/** Returns their size. Rules always travel with a request, so there is no way around the limit. */
function checkRules(rules: readonly Rule[]): number {
  let total = 0;
  for (const { source, text } of rules) {
    total += Buffer.byteLength(text);
    if (total > maxInline) {
      const reason = `ここまでの規約の合計が ${maxInline / 1024} KiB を超えています。常に守る内容だけを残し、詳しい手順はスキルに移してください`;
      throw new LayerError(source, reason);
    }
  }
  return total;
}

/** One skill can refer to the files of another, so either all of them are packed or none. */
function needsPack(skills: readonly DeliveredSkill[], room: number): boolean {
  const complete = skills.every(({ files, text }) => text !== undefined && Object.keys(files).length === 1);
  const size = skills.reduce((total, { text = '' }) => total + Buffer.byteLength(text), 0);
  return !complete || size > room;
}

function missingSkills(rules: readonly Rule[], skills: readonly DeliveredSkill[]): ContextWarning[] {
  const passages: Passage[] = [...rules];
  for (const { definition, files } of skills) {
    const { folder, layer } = definition;
    if (layer === defaultLayer) continue;
    for (const file of folder.files) {
      const content = file.endsWith('.md') ? lookup(files, packPath(folder.name, file)) : undefined;
      const text = content === undefined ? undefined : decodeFile(content);
      if (text !== undefined) passages.push({ source: placeOf(layer, `${folder.path}/${file}`), text });
    }
  }
  const definitions = skills.map(({ definition }) => definition);
  const bundledWriting = definitions.some(({ layer, name }) => layer === defaultLayer && name === 'writing');
  return findUnbundled(passages, new Set(definitions.map(({ name }) => name)), bundledWriting);
}
