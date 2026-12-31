import type { Denial } from '@sacty/contracts/config';
import { canonicalJson } from '@sacty/contracts/json';
import { ContextFormat } from '@sacty/contracts/project';
import type { ContextLocation } from '@sacty/contracts/project';
import type { SettingsImpact } from '@sacty/contracts/project-edit';

import { same } from '../compare.js';
import { definitionOf, impact, listed } from './outlook.js';
import type { DefinitionOutlook, Guidance, ImpactSettings } from './outlook.js';

/**
 * Tells what other guidance means: which limits no longer apply, and who decides
 * about the rules from then on. Whether it can be read at all belongs to the
 * intake. No prohibition is quoted, because it can come from another repository.
 */
export function compareGuidance(
  before: DefinitionOutlook,
  after: DefinitionOutlook,
  sameRepository: ImpactSettings['sameRepository'],
): SettingsImpact[] {
  const { context: old } = definitionOf(before);
  const { context: now } = definitionOf(after);
  if (same(old, now) || after.guidance.fault !== undefined) return [];

  const repository = now.repo ?? after.definition.url;
  const moved = !sameRepository(old.repo ?? before.definition.url, repository);
  const from = `規約を${placeOf(now)}から読みます`;
  const owner = moved ? `。以後は、${repository} を編集できる人が規約を決めます` : '';
  if (before.guidance.fault !== undefined) {
    const unknown = '。今の規約は読めないため、禁止や保護が減るかは比べられません';
    return [impact('changed', `${from}${owner}${unknown}`)];
  }

  const earlier = before.guidance.snapshot;
  const later = after.guidance.snapshot;
  if (same(earlier.stages, later.stages) && later.versions?.at(-1)?.origin === 'local') {
    const message = `規約の取得元の指定が${placeOf(now)}に変わります。今は運用者が指定した手元の規約を使うため、規約は変わりません`;
    return [impact('changed', message)];
  }
  return [...weakened(earlier, later), impact('changed', `${from}${owner}${describeContent(earlier, later)}`)];
}

function describeContent(before: Guidance, after: Guidance): string {
  if (same(before.stages, after.stages)) return '。内容は今と同じです';
  const { rules, skills } = unusedItems(before, after);
  const unused = [
    ...(rules > 0 ? [`規約 ${rules} 件`] : []),
    ...(skills.length > 0 ? [`スキル（${listed(skills)}）`] : []),
  ];
  return unused.length === 0 ? '' : `。今の${unused.join('と')}は使わなくなります`;
}

/** The limits of the earlier guidance that the later one does not have. */
function weakened(before: Guidance, after: Guidance): SettingsImpact[] {
  const found: SettingsImpact[] = [];
  if (hasOwnGuidance(before) && !hasOwnGuidance(after)) {
    const message =
      'プロジェクトの規約が見つからず、同梱の規約だけになります。context の場所と形式を確認してください';
    found.push(impact('loosened', message));
  }
  const kept = denialsOf(after);
  const lifted = denialsOf(before).filter((denial) => !kept.some((other) => covers(other, denial)));
  if (lifted.length > 0) {
    const sources = [...new Set(lifted.map(({ source }) => source))];
    const message = `規約の禁止 ${lifted.length} 件が効かなくなります（${listed(sources)}）`;
    found.push(impact('loosened', message));
  }
  const still = protectionsOf(after);
  const unprotected = [...protectionsOf(before)].filter((name) => !still.has(name));
  if (unprotected.length > 0) {
    found.push(impact('loosened', `上書きを禁じる保護がなくなります（${listed(unprotected)}）`));
  }
  return found;
}

/** Fits between two Japanese words, so a name brings its own spaces. */
function placeOf({ format, path, ref, repo }: ContextLocation): string {
  const repository = repo === undefined ? '登録した Git' : ` ${repo}`;
  const version = ref === undefined ? ' ' : `（${ref}）`;
  const directory = path === '.' ? '直下' : ` ${path} `;
  const kind = format === ContextFormat.kouba ? '（kouba 形式）' : '';
  return `${repository}${version}の${directory}${kind}`;
}

/** Without a record, the format adds nothing of its own. Prohibitions alone are guidance as well. */
function hasOwnGuidance(guidance: Guidance): boolean {
  const { record, versions = [] } = guidance;
  if (record === undefined || denialsOf(guidance).length > 0) return true;
  const builtin = versions.filter(({ origin }) => origin === 'builtin').map(({ name }) => `${name}/`);
  return record.items.some(
    ({ source, use }) => use === 'adopted' && !builtin.some((layer) => source.startsWith(layer)),
  );
}

/** Each one once, because the same ones usually apply to every stage. */
function denialsOf({ stages }: Guidance): Denial[] {
  const all = Object.values(stages).flatMap((material) => material?.denials ?? []);
  return [...new Map(all.map((denial) => [canonicalJson({ ...denial, source: undefined }), denial])).values()];
}

/** Whether everything that the second one forbids stays forbidden. A wider rule is no loss. */
function covers(rule: Denial, denial: Denial): boolean {
  if (rule.provider !== denial.provider) return false;
  // This CLI does not start at all.
  if ('unenforceable' in rule) return true;
  if ('command' in rule) {
    return 'command' in denial && rule.command.every((word, index) => word === denial.command[index]);
  }
  // The name of a tool without a pattern stands for all of its uses.
  return 'rule' in denial && (rule.rule === denial.rule || rule.rule === denial.rule.split('(', 1)[0]);
}

function protectionsOf({ record, stages }: Guidance): Set<string> {
  // The record also has the protected names for which there is no skill.
  const names = (record?.items ?? []).flatMap(({ locked, name }) =>
    locked && name !== undefined ? [`スキル ${name}`] : [],
  );
  for (const material of Object.values(stages)) {
    const { knowledge = {}, rules = [], skills = {} } = material ?? {};
    for (const { locked, name } of rules) if (locked && name !== undefined) names.push(`規約 ${name}`);
    for (const [name, { locked }] of Object.entries(skills)) if (locked) names.push(`スキル ${name}`);
    for (const [name, { locked }] of Object.entries(knowledge)) if (locked) names.push(`資料 ${name}`);
  }
  return new Set(names);
}

/** Rules are compared by their text, since most have no name, and skills by the name that people use. */
function unusedItems(before: Guidance, after: Guidance): { rules: number; skills: string[] } {
  const rulesOf = ({ stages }: Guidance): Set<string> =>
    new Set(Object.values(stages).flatMap((material) => (material?.rules ?? []).map(({ text }) => text)));
  const skillsOf = ({ stages }: Guidance): Set<string> =>
    new Set(Object.values(stages).flatMap((material) => Object.keys(material?.skills ?? {})));
  return {
    rules: rulesOf(before).difference(rulesOf(after)).size,
    skills: [...skillsOf(before).difference(skillsOf(after))],
  };
}
