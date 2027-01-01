import type { ProjectDefinition, ProjectFault, TargetDefinition } from '@sacty/contracts/project';
import type { SettingsImpact } from '@sacty/contracts/project-edit';

import { lookup } from '../../policy/shape.js';
import { includes } from '../compare.js';
import { within } from '../scope.js';
import { adviseSelection } from '../selectable.js';
import { actorFor, definitionOf, impact, listed } from './outlook.js';
import type { DefinitionOutlook, Findings, ImpactSettings } from './outlook.js';

/** What a target can be used for, from nothing over questions to every request. */
const Use = { none: 0, questions: 1, all: 2 } as const;

type Status =
  { use: typeof Use.all; fault?: never } | { use: typeof Use.none | typeof Use.questions; fault: ProjectFault };

interface Entry {
  name: string;
  status: Status;
  /** Absent if the definition of the target has an error. */
  target?: TargetDefinition;
}

/** One of the two limits of a target. If omitted, it is the whole repository. */
type Scope = (target: TargetDefinition) => string[] | undefined;

const fetched: Scope = ({ source_paths }) => source_paths;

/** Without its own list, everything that is fetched may be changed. */
const editable: Scope = ({ allowed_paths, source_paths }) => allowed_paths ?? source_paths;

/** Both versions, with the settings that decide about them. */
interface Comparison extends ImpactSettings {
  before: DefinitionOutlook;
  after: DefinitionOutlook;
}

/** Tells which targets come and go, and which limits and checks no longer apply to them. */
export function compareTargets(
  before: DefinitionOutlook,
  after: DefinitionOutlook,
  settings: ImpactSettings,
): Findings {
  const comparison: Comparison = { ...settings, before, after };
  const old = entriesOf(before);
  const now = entriesOf(after);
  const impacts: SettingsImpact[] = [];
  const stopped: { name: string; reason: string }[] = [];
  // By their number, because the name of a broken entry can be its position in the file.
  const moreErrors = countErrors(definitionOf(after)) > countErrors(definitionOf(before));

  for (const { name, status, target } of old.values()) {
    if (now.has(name) || status.use === Use.none) continue;
    const message = `対象 ${name}（${target?.repository}）がなくなり、依頼で選べなくなります`;
    impacts.push(impact('lost', message, { target: name }));
  }
  for (const entry of now.values()) {
    const { name, status, target } = entry;
    const earlier = old.get(name);
    if (target !== undefined && earlier?.target === undefined) {
      impacts.push(describeNew(comparison, { ...entry, target }, earlier !== undefined));
      continue;
    }
    impacts.push(...describeUse(entry, earlier, settings.config));
    const newly = earlier === undefined ? moreErrors : status.use < earlier.status.use;
    if (newly && status.fault !== undefined) stopped.push({ name, reason: status.fault.message });
    // Once the reason is corrected, the change is compared again.
    else if (target !== undefined) impacts.push(...compareDetails(comparison, { ...entry, target }));
  }

  const usable = [...old.values()].some(({ status }) => status.use !== Use.none);
  if (usable && now.size === 0) {
    const message = '作業対象がなくなるため、コードを扱う依頼はできません。相談と調査は対象なしで依頼できます';
    impacts.push(impact('lost', message));
  }
  if (old.size === 1 && now.size > 1) {
    const message = `対象が ${now.size} 件になるため、コードを扱う依頼では、対象か Issue の URL を指定する必要があります`;
    impacts.push(impact('changed', message));
  }
  // Targets that name the same place have their reason in common.
  const groups = Map.groupBy(stopped, ({ reason }) => reason);
  const stops = [...groups].map(
    ([reason, group]) => `対象 ${group.map(({ name }) => name).join('、')}: ${reason}`,
  );
  return { impacts, stops };
}

/**
 * The same for a definition that replaces an unreadable one. Nothing can be
 * compared, so it names what is wide open and what still cannot be used.
 */
export function describeTargets(after: DefinitionOutlook, config: ImpactSettings['config']): SettingsImpact[] {
  const entries = [...entriesOf(after).values()];
  const unlimited = (scope: Scope, effect: string): string => {
    const open = entries.filter(({ target }) => target !== undefined && scope(target) === undefined);
    const names = listed(open.map(({ name }) => name));
    return open.length === 0 ? '' : `。対象 ${names} は、リポジトリ全体を${effect}`;
  };
  const scopes = unlimited(fetched, '取得します') + unlimited(editable, '変更できます');
  const message = `今の定義は読めないため、制限や検証が減るかを比べられません。差分を確認してください${scopes}`;
  return [impact('changed', message), ...entries.flatMap((entry) => describeUse(entry, undefined, config))];
}

function entriesOf(outlook: DefinitionOutlook): Map<string, Entry> {
  const { faults, read_only: limited = {} } = outlook;
  const { targets } = definitionOf(outlook);
  const statusOf = (name: string): Status => {
    const fault = lookup(faults, name);
    if (fault !== undefined) return { use: Use.none, fault };
    const limit = lookup(limited, name);
    return limit === undefined ? { use: Use.all } : { use: Use.questions, fault: limit };
  };
  const names = new Set([...Object.keys(targets), ...Object.keys(faults)]);
  return new Map(
    [...names].map((name) => [name, { name, status: statusOf(name), target: lookup(targets, name) }]),
  );
}

function countErrors({ faults = {} }: ProjectDefinition): number {
  return Object.keys(faults).length;
}

/** Says nothing about a target that is as usable as before, or as unusable for the same reason. */
function describeUse(
  { name, status, target }: Entry,
  earlier: Entry | undefined,
  config: ImpactSettings['config'],
): SettingsImpact[] {
  const before = earlier?.status;
  const { fault, use } = status;
  if (fault === undefined) {
    if (before === undefined || before.use === Use.all) return [];
    const limit = before.use === Use.none ? '' : '、コードを変える依頼にも';
    return [impact('gained', `対象 ${name} が${limit}使えるようになります`, { target: name })];
  }

  const details = { target: name, needs: actorOf(status, target, config) };
  if (before !== undefined && use < before.use) {
    const limit = use === Use.none ? '' : '相談と調査だけになり、コードを変える依頼には';
    return [impact('lost', `対象 ${name} は、${limit}使えなくなります。${fault.message}`, details)];
  }
  if (before !== undefined && use > before.use) {
    const message = `対象 ${name} を相談と調査に使えるようになります。ほかの依頼にはまだ使えません。${fault.message}`;
    return [impact('gained', message, details)];
  }
  if (before?.fault?.message === fault.message) return [];
  const limit = use === Use.none ? '' : '相談と調査のほかには';
  return [impact('changed', `対象 ${name} は、変更後も${limit}使えません。${fault.message}`, details)];
}

/**
 * The editor can correct what the definition selects, and select a check that the
 * operator offers. Only the operator can add what is missing for all of that.
 */
function actorOf(
  { fault, use }: Status,
  target: TargetDefinition | undefined,
  { environments }: ImpactSettings['config'],
): SettingsImpact['needs'] {
  if (fault === undefined) return undefined;
  if (use !== Use.questions || target === undefined) return actorFor(fault);
  const selects = target.environments !== undefined || target.checks !== undefined;
  return selects || adviseSelection(target, environments) !== undefined ? 'editor' : actorFor(fault);
}

/** The targets that work on the repository of this one before the change, also if the change removes them. */
function peersOf(
  { before, sameRepository }: Comparison,
  { repository }: TargetDefinition,
): [string, TargetDefinition][] {
  return Object.entries(definitionOf(before).targets).filter(([, peer]) =>
    sameRepository(peer.repository, repository),
  );
}

/** How a target gets around the limits of its peers. */
interface Excess {
  parts: string[];
  /** The checks that all of them run and this one does not. */
  missing: string[][];
}

function findExcess(
  comparison: Comparison,
  { name, status, target }: Required<Entry>,
  repository: string,
): Excess {
  const { after, before, config } = comparison;
  const peers = peersOf(comparison, target);
  // A target only for questions changes nothing and runs no check, so it must not hide what the others limit.
  const changing = peers.filter(([peer]) => lookup(before.read_only ?? {}, peer) === undefined);
  const editors = changing.length > 0 ? changing : peers;
  const exceeds = (scope: Scope, others: typeof peers): boolean => {
    const limits = others.map(([, peer]) => scope(peer));
    // Without a limit, one of them reaches everything already.
    if (limits.length === 0 || limits.includes(undefined)) return false;
    const reached = limits.flatMap((paths) => paths ?? []);
    return !within(scope(target), reached);
  };
  // Until the target has an environment, nobody can tell which checks that one always runs.
  const missing =
    status.use === Use.all
      ? without(
          common(editors.map(([peer]) => requiredChecks(before, peer, config))),
          requiredChecks(after, name, config),
        )
      : [];

  const others = `${repository} を扱う今の対象`;
  const parts: string[] = [];
  if (exceeds(fetched, peers)) parts.push(`${others}では取得しない所も、取得するようになります`);
  if (exceeds(editable, editors)) parts.push(`${others}では変更できない所も、変更できるようになります`);
  if (missing.length > 0) {
    parts.push(`${others}で必ず行う検証（${commands(missing)}）を、この対象では行いません`);
  }
  return { parts, missing };
}

/**
 * A target that had no usable definition before. It can get around the limits of
 * another one for the same repository, which matters more than the target itself.
 */
function describeNew(comparison: Comparison, entry: Required<Entry>, repaired: boolean): SettingsImpact {
  const { config } = comparison;
  const { name, status, target } = entry;
  const excess = findExcess(comparison, entry, '同じ Git');
  const action = repaired ? 'の不備を直します' : 'を追加します';
  const parts = [
    `対象 ${name}（${target.repository}）${action}`,
    describeFetched(target),
    describeEditable(target),
    ...excess.parts,
  ];
  if (status.use === Use.none) {
    parts.push(`まだ使えません。${status.fault.message}`);
    // Otherwise, nobody would learn about it until the operator has permitted the repository.
    const advice = adviseSelection(target, config.environments);
    if (advice !== undefined) parts.push(`このほかに、コードを変える依頼には検証の選択も必要です。${advice}`);
  }
  if (status.use === Use.questions) parts.push(`まだ相談と調査だけに使えます。${status.fault.message}`);
  const kind = excess.parts.length > 0 ? 'loosened' : 'gained';
  return impact(kind, parts.join('。'), { target: name, needs: actorOf(status, target, config) });
}

/**
 * A target that goes to another repository. The same path is another file there, so
 * its own earlier paths say nothing. The limits of the targets there do.
 */
function describeMove(
  comparison: Comparison,
  { name, target }: Required<Entry>,
  old: TargetDefinition,
  excess: Excess,
): SettingsImpact {
  const parts = [
    `対象 ${name} の Git が ${old.repository} から ${target.repository} に変わります。以後の作業と PR は、変更後の Git で行います`,
    describeFetched(target),
    describeEditable(target),
    ...excess.parts,
  ];
  // This compares no paths, only whether there is a limit at all.
  const opened = [fetched, editable].some((scope) => scope(old) !== undefined && scope(target) === undefined);
  if (opened && excess.parts.length === 0) {
    parts.push('今の Git で絞っている範囲が、変更後の Git では全体になります');
  }
  const usual = peersOf(comparison, target).length > 0 ? 'changed' : 'gained';
  const kind = opened || excess.parts.length > 0 ? 'loosened' : usual;
  return impact(kind, parts.join('。'), { target: name });
}

/** Compares a target that both versions define. */
function compareDetails(comparison: Comparison, entry: Required<Entry>): SettingsImpact[] {
  const { after, before, config, sameRepository } = comparison;
  const { name, target: now } = entry;
  const old = definitionOf(before).targets[name];
  const about = { target: name };
  const found: SettingsImpact[] = [];

  const excess = sameRepository(old.repository, now.repository)
    ? undefined
    : findExcess(comparison, entry, '変更後の Git');
  if (excess !== undefined) found.push(describeMove(comparison, entry, old, excess));
  if (old.branch !== now.branch) {
    const [from, to] = [old, now].map(({ branch }) => branch ?? '既定のブランチ');
    const message = `対象 ${name} の作業を始めるブランチが、${from} から ${to} に変わります`;
    found.push(impact('changed', message, about));
  }
  if (excess === undefined) found.push(...compareScopes(name, old, now));
  const fewer = without(requiredChecks(before, name, config), requiredChecks(after, name, config));
  // The move has named some of them already.
  const missing = without(fewer, excess?.missing ?? []);
  if (missing.length > 0) {
    const message = `対象 ${name} で必ず行う検証が減ります（${commands(missing)}）`;
    found.push(impact('loosened', message, about));
  }
  return [...found, ...compareEnvironments(comparison, name)];
}

/** Only for one repository, because the paths of two have nothing in common. */
function compareScopes(name: string, old: TargetDefinition, now: TargetDefinition): SettingsImpact[] {
  const about = { target: name };
  const found: SettingsImpact[] = [];
  // Apart from each other, because more can be fetched while the same may be changed.
  if (!within(fetched(now), fetched(old))) {
    const earlier = `今は ${listed(fetched(old) ?? [])} だけです`;
    const more = addedPaths(fetched(now), fetched(old));
    const message = `対象 ${name} で、今は取得しない所${more}も取得するようになります。${describeFetched(now)}。${earlier}`;
    found.push(impact('loosened', message, about));
  } else if (!within(fetched(old), fetched(now))) {
    const limit = '範囲の外は、担当が読めず、検証でも使えません';
    const message = `対象 ${name} の取得する範囲が狭まります。${describeFetched(now)}。${limit}`;
    found.push(impact('lost', message, about));
  }
  if (!within(editable(now), editable(old))) {
    const earlier = `今は ${listed(editable(old) ?? [])} だけです`;
    const more = addedPaths(editable(now), editable(old));
    const message = `対象 ${name} で、今は変更できない所${more}も変更できるようになります。${describeEditable(now)}。${earlier}`;
    found.push(impact('loosened', message, about));
  } else if (!within(editable(old), editable(now))) {
    const message = `対象 ${name} の変更できる範囲が狭まります。${describeEditable(now)}`;
    found.push(impact('lost', message, about));
  }
  return found;
}

/** Only for a target that has environments in both versions. Any other case changes what it can be used for. */
function compareEnvironments({ after, before }: Comparison, name: string): SettingsImpact[] {
  const old = lookup(before.environments ?? {}, name);
  const now = lookup(after.environments ?? {}, name);
  if (old === undefined || now === undefined) return [];
  const added = now.filter((environment) => !old.includes(environment));
  const removed = old.filter((environment) => !now.includes(environment));
  const [selected, selects] = [before, after].map(
    (outlook) => definitionOf(outlook).targets[name].environments !== undefined,
  );
  const opened = selected && !selects;
  const parts: string[] = [];
  // The list can be the same today, but from now on it grows with the settings of the operator.
  if (opened) {
    parts.push(
      `指定がなくなり、運用者が登録した環境のうち、検証の条件に合うものすべて（${listed(now)}）が候補になります`,
    );
  } else if (added.length > 0) parts.push(`${listed(added)} が加わります`);
  if (removed.length > 0) parts.push(`${listed(removed)} は使えなくなります`);
  if (parts.length === 0) return [];
  const message = `対象 ${name} の作業環境の候補が変わります。${parts.join('。')}`;
  return [impact(opened || added.length > 0 ? 'gained' : 'lost', message, { target: name })];
}

/**
 * The checks that run whichever permitted environment is chosen: those that the
 * target selects, and those that all of its environments always run. A check that
 * only moves from one to the other is therefore not missing.
 */
function requiredChecks(
  outlook: DefinitionOutlook,
  name: string,
  { environments: registered = {} }: ImpactSettings['config'],
): string[][] {
  const { checks: selected = [] } = definitionOf(outlook).targets[name];
  const candidates = lookup(outlook.environments ?? {}, name) ?? [];
  const always = common(candidates.map((candidate) => lookup(registered, candidate)?.checks ?? []));
  return [...selected, ...without(always, selected)];
}

function common([first = [], ...others]: readonly string[][][]): string[][] {
  return first.filter((command) => others.every((list) => includes(list, command)));
}

function without(all: readonly string[][], removed: readonly string[][]): string[][] {
  return all.filter((command) => !includes(removed, command));
}

function commands(list: readonly string[][]): string {
  return listed(list.map((command) => command.join(' ')));
}

function describeFetched(target: TargetDefinition): string {
  return `取得するのは${place(fetched(target))}です`;
}

function describeEditable(target: TargetDefinition): string {
  return `変更できるのは${place(editable(target))}です`;
}

/** Named by themselves, because only the first paths of a long list are shown. */
function addedPaths(now: string[] | undefined, old: string[] | undefined): string {
  const added = (now ?? []).filter((path) => !within([path], old));
  return added.length === 0 ? '' : `（${listed(added)}）`;
}

function place(paths: string[] | undefined): string {
  return paths === undefined ? 'リポジトリ全体' : ` ${listed(paths)} `;
}
