import { posix } from 'node:path';

import { namePattern } from '@sacty/contracts/config';
import type { Skill } from '@sacty/contracts/config';
import type { ContextWarning } from '@sacty/contracts/task';
import type { File, Files } from '@sacty/contracts/worktree';
import { maxFile, maxFiles, maxTotal, nameKey } from '@sacty/domain/job/files';
import { isProgram } from '@sacty/domain/job/programs';
import { safeSource } from '@sacty/system/worktree/paths';

import { parseYaml } from '../load/yaml.js';
import { decodeFile, fileAt, LayerError, listed, placeOf, shown } from './layer.js';
import type { Layer } from './layer.js';
import { packPath, skillFile, splitFiles } from './layout.js';
import type { SkillFolder } from './layout.js';
import type { Definition } from './registry.js';

export interface SkillDefinition extends Definition {
  layer: Layer;
  folder: SkillFolder;
}

export interface DeliveredSkill {
  definition: SkillDefinition;
  /** Without the text, which depends on how the skills are delivered. */
  skill: Omit<Skill, 'text' | 'packed'>;
  /** Absent if SKILL.md is not a text. */
  text: string | undefined;
  /** Every file of the skill by its path in the pack. */
  files: Files;
}

const mebibyte = 1024 * 1024;

const scriptEnding = /\.(?:[cm]?[jt]s|bash|pl|py|rb|sh)$/;

/**
 * Reads a skill that is still in effect after the last layer. Returns nothing if
 * it is blank, which is a way to switch off the skill of an earlier layer.
 */
export function deliverSkill(
  definition: SkillDefinition,
  warnings: ContextWarning[],
): DeliveredSkill | undefined {
  const { name, item, layer, folder } = definition;
  if (!namePattern.test(name) || !safeSource(packPath(name, skillFile))) {
    throw new LayerError(
      item.source,
      `スキル名 ${name} は使えません。英数字で始まる 63 文字以内で、認証情報や鍵を示さない名前に変えるか、下位の層の remove.skills で除いてください`,
    );
  }
  const { delivered, withheld } = splitFiles(folder);
  const files: Files = {};
  for (const file of delivered) {
    const path = `${folder.path}/${file}`;
    const content = fileAt(layer, path);
    if (sizeOf(content) > maxFile) {
      throw new LayerError(placeOf(layer, path), `1 ファイルの上限 ${maxFile / mebibyte} MiB を超えています`);
    }
    files[packPath(name, file)] = content;
  }

  const warn = (message: string): number => warnings.push({ source: item.source, message });
  if (withheld.length > 0) {
    warn(`認証情報や鍵を示す名前か、扱えない名前のファイルは渡しません（${listed(withheld)}）`);
  }
  const passive = delivered.filter((file) => isPassiveScript(file, files[packPath(name, file)]));
  if (passive.length > 0) {
    warn(
      `実行属性のないスクリプトは、読むための資料として渡します（${listed(passive)}）。起動するには、ファイルの先頭に #! の行を書き、Git で実行属性を付けてください`,
    );
  }
  const unstartable = delivered.filter((file) => isUnstartable(file, files[packPath(name, file)]));
  if (unstartable.length > 0) {
    warn(
      `実行属性があっても、#! で始まらないファイルは起動できないため、読むための資料として渡します（${listed(unstartable)}）。起動するには、ファイルの先頭に #!/usr/bin/env node のような行を書いてください`,
    );
  }

  const text = decodeFile(files[packPath(name, skillFile)]);
  if (text?.trim() === '' && delivered.length === 1) {
    warn('内容がないため、スキルとして渡しません');
    return undefined;
  }
  const description = readDescription(text ?? '');
  const skill: DeliveredSkill['skill'] = { source: item.source, locked: item.locked ?? false };
  if (description === undefined) {
    warn('説明（description）を読めないため、スキルの一覧には名前だけを示します');
  } else {
    skill.description = description;
  }
  return { definition, skill, text, files };
}

/** Rejects what no worker could unpack. Nothing is ever cut to fit a limit. */
export function checkDelivery(skills: readonly DeliveredSkill[]): void {
  const size = ({ files }: DeliveredSkill): number =>
    Object.values(files).reduce((total, file) => total + sizeOf(file), 0);
  checkTotal(skills, size, maxTotal, `容量の上限 ${maxTotal / mebibyte} MiB`);
  checkTotal(skills, ({ files }) => Object.keys(files).length, maxFiles, `件数の上限 ${maxFiles} 件`);

  // Such names would be one file, or a file and a folder, on some disks.
  const known = new Map<string, string>();
  for (const { files } of skills) {
    for (const path of Object.keys(files)) {
      const other = known.get(nameKey(path));
      if (other !== undefined) throw collision(path, other);
      known.set(nameKey(path), path);
    }
  }
  for (const [key, path] of known) {
    for (let folder = posix.dirname(key); folder !== '.'; folder = posix.dirname(folder)) {
      const other = known.get(folder);
      if (other !== undefined) throw collision(path, other);
    }
  }
}

function checkTotal(
  skills: readonly DeliveredSkill[],
  measure: (skill: DeliveredSkill) => number,
  limit: number,
  text: string,
): void {
  if (skills.reduce((total, skill) => total + measure(skill), 0) <= limit) return;
  const largest = skills.reduce((a, b) => (measure(b) > measure(a) ? b : a));
  throw new LayerError(
    largest.skill.source,
    `スキル全体のファイルが、${text}を超えています。最も大きいこのスキルから減らしてください`,
  );
}

function collision(path: string, other: string): LayerError {
  return new LayerError(
    shown(path),
    `${shown(other)} と、大文字と小文字か、文字の合成だけが違う名前です。どちらかの名前を変えてください`,
  );
}

function sizeOf({ data }: File): number {
  return Buffer.byteLength(data, 'base64');
}

/** An example elsewhere in a skill can look the same, but is not meant to run. */
function isPassiveScript(path: string, { data, executable }: File): boolean {
  if (executable) return false;
  const marked = Buffer.from(data.slice(0, 4), 'base64').toString('latin1').startsWith('#!');
  return marked || (/(?:^|\/)(?:bin|scripts)\//.test(path) && scriptEnding.test(path));
}

/** Some disks mark every file as executable, so a document with that mark is not worth a warning. */
function isUnstartable(path: string, file: File): boolean {
  const meant = scriptEnding.test(path) || !posix.basename(path).includes('.');
  return file.executable === true && meant && !isProgram(file);
}

/** Only the description counts. No other field of a skill grants or selects anything. */
function readDescription(text: string): string | undefined {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (header === undefined) return undefined;
  try {
    const node = parseYaml(header);
    const value = node.kind === 'map' ? node.fields.get('description') : undefined;
    if (value?.kind !== 'scalar' || typeof value.value !== 'string') return undefined;
    return value.value.trim() || undefined;
  } catch {
    return undefined;
  }
}
