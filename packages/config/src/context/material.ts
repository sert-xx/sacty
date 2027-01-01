import type { EnvironmentRule, Material, References, Rule, Skill } from '@sacty/contracts/config';

const maxRules = 32 * 1024;
const maxMaterial = 256 * 1024;
const maxSkills = 64;
const maxDocuments = 128;

/**
 * The state between two layers. Entries are replaced and never modified, so
 * that every stage can start from the same shared ones.
 */
export interface Draft {
  rules: Rule[];
  skills: Map<string, Skill>;
  knowledge: Map<string, Skill>;
  profiles: Map<string, EnvironmentRule>;
  references: Required<References>;
}

export function createDraft(): Draft {
  return {
    rules: [],
    skills: new Map(),
    knowledge: new Map(),
    profiles: new Map(),
    references: { mcp: [], services: [], environments: [] },
  };
}

export function copyDraft(draft: Draft): Draft {
  return {
    rules: [...draft.rules],
    skills: new Map(draft.skills),
    knowledge: new Map(draft.knowledge),
    profiles: new Map(draft.profiles),
    references: draft.references,
  };
}

export function removeSkills(items: Map<string, Skill>, names: readonly string[]): void {
  for (const name of names) {
    if (items.get(name)?.locked) throw new Error(`保護された資料 ${name} を削除できません`);
    items.delete(name);
  }
}

export function setSkill(items: Map<string, Skill>, name: string, source: string, text: string): void {
  if (items.get(name)?.locked) throw new Error(`保護された資料 ${name} を上書きできません`);
  items.set(name, { source, text, locked: false });
}

export function lockSkills(items: Map<string, Skill>, names: readonly string[]): void {
  for (const name of names) {
    const item = items.get(name);
    if (item === undefined) throw new Error(`保護対象の資料 ${name} がありません`);
    items.set(name, { ...item, locked: true });
  }
}

export function checkSize({ rules, skills, knowledge }: Draft): void {
  const size = (items: Iterable<{ text: string }>): number =>
    [...items].reduce((total, { text }) => total + Buffer.byteLength(text), 0);
  const ruleSize = size(rules);
  if (ruleSize > maxRules) throw new Error('規約が32 KiBを超えています');
  const total = ruleSize + size(skills.values()) + size(knowledge.values());
  if (total > maxMaterial || skills.size > maxSkills || skills.size + knowledge.size > maxDocuments) {
    throw new Error('スキルと資料の合計サイズまたは件数が上限を超えています');
  }
}

/** Leaves out empty optional fields, so that equal guidance has one digest. */
export function toMaterial({ rules, skills, knowledge, profiles, references }: Draft): Material {
  const material: Material = { rules, skills: Object.fromEntries(skills) };
  if (knowledge.size > 0) material.knowledge = Object.fromEntries(knowledge);
  if (profiles.size > 0) material.profiles = Object.fromEntries(profiles);
  const used: References = {};
  if (references.mcp.length > 0) used.mcp = references.mcp;
  if (references.services.length > 0) used.services = references.services;
  if (references.environments.length > 0) used.environments = references.environments;
  if (Object.keys(used).length > 0) material.references = used;
  return material;
}
