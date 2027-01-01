import { posix } from 'node:path';

import type { GitDocument, References, Rule } from '@sacty/contracts/config';

import type { ContextStage } from './files.js';
import { readManifest } from './manifest.js';
import { checkSize, lockSkills, removeSkills, setSkill } from './material.js';
import type { Draft } from './material.js';
import { mergeProfiles } from './profile.js';
import { combineReferences, permitted } from './references.js';

/** Applies one Git layer. What it locks is protected from every later layer. */
export function applyDocument(
  draft: Draft,
  { version, files }: GitDocument,
  stage: ContextStage,
  allow: Required<References>,
): void {
  const { locked, remove, references, profiles } = readManifest(files);
  if (references.environments.length > 0 && version.stage !== undefined) {
    throw new Error('作業環境は全工程に共通の Git 層に指定してください');
  }
  if (!permitted(references, allow)) {
    throw new Error('許可されていない MCP・サービス・環境への参照があります');
  }
  mergeProfiles(draft.profiles, profiles);
  draft.references = combineReferences(draft.references, references);

  for (const name of remove.rules ?? []) removeRule(draft.rules, name);
  removeSkills(draft.skills, remove.skills ?? []);
  removeSkills(draft.knowledge, remove.knowledge ?? []);

  applyTexts(draft, version.name, files, stage);

  for (const name of locked.rules ?? []) lockRule(draft.rules, name);
  lockSkills(draft.skills, locked.skills ?? []);
  lockSkills(draft.knowledge, locked.knowledge ?? []);
  checkSize(draft);
}

function applyTexts(
  draft: Draft,
  layer: string,
  files: Readonly<Record<string, string>>,
  stage: ContextStage,
): void {
  const skills = new Set<string>();
  for (const name of Object.keys(files).sort()) {
    if (name.endsWith('.yaml')) continue;
    const source = `${layer}/${name}`;
    const text = files[name].trim();
    const key = posix.basename(name, '.md');
    switch (name.includes('/') ? name.split('/')[0] : '') {
      case 'decisions':
        // Only added for its own project, after all shared layers.
        break;
      case 'skills': {
        const skill = posix.basename(posix.dirname(name));
        if (skills.has(skill)) throw new Error(`スキル ${skill} が同じ層で重複しています`);
        skills.add(skill);
        setSkill(draft.skills, skill, source, text);
        break;
      }
      case 'knowledge':
        setSkill(draft.knowledge, key, source, text);
        break;
      case 'rules':
        setRule(draft.rules, { name: key, source, text });
        break;
      case 'instructions':
        if (appliesTo(key, stage)) draft.rules.push({ source, text });
        break;
      default:
        draft.rules.push({ source, text });
    }
  }
}

function appliesTo(instruction: string, stage: ContextStage): boolean {
  return (
    instruction === 'common' ||
    instruction === stage ||
    (instruction === 'implementation' && stage === 'implement')
  );
}

// Free text accumulates and has no name. Only a named rule can be replaced.
function findRule(rules: readonly Rule[], name: string): number {
  return rules.findIndex((rule) => rule.name === name);
}

function setRule(rules: Rule[], rule: Rule & { name: string }): void {
  const index = findRule(rules, rule.name);
  if (index < 0) {
    rules.push(rule);
    return;
  }
  if (rules[index].locked) throw new Error(`保護された規約 ${rule.name} を変更できません`);
  rules[index] = rule;
}

function removeRule(rules: Rule[], name: string): void {
  const index = findRule(rules, name);
  if (index < 0) return;
  if (rules[index].locked) throw new Error(`保護された規約 ${name} を削除できません`);
  rules.splice(index, 1);
}

function lockRule(rules: Rule[], name: string): void {
  const index = findRule(rules, name);
  if (index < 0) throw new Error(`保護対象の規約 ${name} がありません`);
  rules[index] = { ...rules[index], locked: true };
}
