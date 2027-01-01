/**
 * What a change of a project definition means for new requests, and whether it
 * may be proposed at all. It only compares two readings that the caller has
 * made, with the rules that also decide about the preview and the intake.
 */
import type { SettingsImpact } from '@sacty/contracts/project-edit';

import { same } from './compare.js';
import { compareGuidance } from './impact/guidance.js';
import { baseBackends, compareIntake } from './impact/intake.js';
import { actorFor, definitionOf, impact, visible } from './impact/outlook.js';
import type { BrokenDefinition, DefinitionOutlook, ImpactSettings } from './impact/outlook.js';
import { compareTargets, describeTargets } from './impact/targets.js';

export type { BrokenDefinition, DefinitionOutlook, ImpactSettings } from './impact/outlook.js';

export interface ChangeJudgment {
  impacts: SettingsImpact[];
  /** Why the change must not be proposed. Absent if people may decide about it. */
  refusal?: string;
}

/** The reasons that one refusal lists. The rest follows once these are corrected. */
const maxReasons = 3;

/**
 * Judges a change of the definition. It only refuses what stops something that
 * works now, because that is never meant. A wider scope or fewer checks can be
 * meant, so people see them and decide. A fault that was there before never
 * refuses anything, or nobody could correct one after the other.
 */
export function judgeChange(
  before: DefinitionOutlook | BrokenDefinition,
  after: DefinitionOutlook | BrokenDefinition,
  settings: ImpactSettings,
): ChangeJudgment {
  const { config, sameRepository } = settings;
  if (after.fault !== undefined) {
    // The error can have been there without an effect, in a file that nothing has used until now.
    const { impacts, stops } = compareIntake(before, after, config);
    if (stops.length > 0) return { impacts, refusal: refuse(stops) };
    const message = `この変更だけでは、まだ使えません。${after.fault.message}`;
    return { impacts: [impact('changed', message, { needs: actorFor(after.fault) })] };
  }
  if (before.fault !== undefined) {
    const { impacts } = compareIntake(before, after, config);
    return { impacts: [...impacts, ...describeTargets(after, config)] };
  }

  // Both are read at one commit. If the place is the same, any difference comes from the connection.
  const moved = !same(definitionOf(before).context, definitionOf(after).context);
  const next = moved ? after : { ...after, guidance: before.guidance };
  const intake = compareIntake(before, next, config);
  const targets = compareTargets(before, next, settings);
  const impacts = [
    ...intake.impacts,
    ...targets.impacts,
    ...compareFeatureNames(before, next),
    ...compareGuidance(before, next, sameRepository),
    ...compareRest(before, next, config),
  ];
  const stops = [...intake.stops, ...targets.stops];
  return stops.length === 0 ? { impacts } : { impacts, refusal: refuse(stops) };
}

/** The commands and connections behind names belong to the operator and never enter a change. */
function compareFeatureNames(before: DefinitionOutlook, after: DefinitionOutlook): SettingsImpact[] {
  const previous = definitionOf(before);
  const next = definitionOf(after);
  const impacts: SettingsImpact[] = [];
  const list = (names: string[] = []) => names.join('、') || 'なし';
  if (!same(previous.pages ?? [], next.pages ?? [])) {
    impacts.push(
      impact(
        'changed',
        `ページの反映先の選択が ${list(previous.pages)} から ${list(next.pages)} に変わります。運用者が登録した名前だけを使えます`,
      ),
    );
  }
  for (const [target, item] of Object.entries(next.targets)) {
    const old = Object.hasOwn(previous.targets, target) ? previous.targets[target].features : undefined;
    if (old !== item.features) {
      const effect = `点検・操作比較の選択が ${old ?? 'なし'} から ${item.features ?? 'なし'} に変わります。運用設定の git_access.features と照合してください`;
      impacts.push(impact(old ? 'loosened' : 'gained', effect, { target }));
    }
  }
  return impacts;
}

function refuse(stops: readonly string[]): string {
  const more = stops.length > maxReasons ? `。ほか ${stops.length - maxReasons} 件` : '';
  return `今使えているものが止まるため、この変更は提案できません。${stops.slice(0, maxReasons).join('。')}${more}`;
}

/** What concerns the whole project and stops nothing by itself. */
function compareRest(
  before: DefinitionOutlook,
  after: DefinitionOutlook,
  config: ImpactSettings['config'],
): SettingsImpact[] {
  const { base_environment: oldBase, name: oldName } = definitionOf(before);
  const { base_environment: base, name } = definitionOf(after);
  const known = before.warnings ?? [];
  const found = (after.warnings ?? [])
    .filter((warning) => !known.includes(warning))
    .map((warning) => impact('changed', warning));
  const backends = baseBackends(after, config);
  // Without any backend, the intake has the reason already.
  if (oldBase !== base && backends.length > 0) {
    const limit = backends.includes(config.defaults.backend)
      ? ''
      : '。既定の実行先では使えないため、依頼で別の実行先を選ぶ必要があります';
    const message = `コードを変えない依頼の作業環境が ${oldBase} から ${base} に変わります${limit}`;
    found.push(impact('changed', message));
  }
  if (oldName !== name) {
    found.push(impact('changed', `表示名が「${visible(oldName)}」から「${visible(name)}」に変わります`));
  }
  return found;
}
