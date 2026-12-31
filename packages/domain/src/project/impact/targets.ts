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
    else if (target !== undefined) impacts.push(...compareDetails(comparison, name));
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
  const open = entries.filter(({ target }) => target !== undefined && target.allowed_paths === undefined);
  const scope =
    open.length === 0 ? '' : `。対象 ${listed(open.map(({ name }) => name))} は、リポジトリ全体を変更できます`;
  const message = `今の定義は読めないため、制限や検証が減るかを比べられません。差分を確認してください${scope}`;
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

/**
 * A target that had no usable definition before. It can get around the limits of
 * another one for the same repository, which matters more than the target itself.
 */
function describeNew(
  { after, before, config, sameRepository }: Comparison,
  { name, status, target }: Required<Entry>,
  repaired: boolean,
): SettingsImpact {
  const peers = Object.entries(definitionOf(before).targets).filter(([, peer]) =>
    sameRepository(peer.repository, target.repository),
  );
  const limits = peers.flatMap(([, { allowed_paths: paths }]) => (paths === undefined ? [] : [paths]));
  const limited = peers.length > 0 && limits.length === peers.length;
  const wider = limited && !within(target.allowed_paths, limits.flat());
  // Until the target has an environment, nobody can tell which checks that one always runs.
  const missing =
    status.use === Use.all
      ? without(
          common(peers.map(([peer]) => requiredChecks(before, peer, config))),
          requiredChecks(after, name, config),
        )
      : [];

  const action = repaired ? 'の不備を直します' : 'を追加します';
  const parts = [`対象 ${name}（${target.repository}）${action}`, describeScope(target)];
  if (wider) parts.push('同じ Git を扱う今の対象では変更できない所も、変更できるようになります');
  if (missing.length > 0) {
    parts.push(`同じ Git を扱う今の対象で必ず行う検証（${commands(missing)}）を、この対象では行いません`);
  }
  if (status.use === Use.none) {
    parts.push(`まだ使えません。${status.fault.message}`);
    // Otherwise, nobody would learn about it until the operator has permitted the repository.
    const advice = adviseSelection(target, config.environments);
    if (advice !== undefined) parts.push(`このほかに、コードを変える依頼には検証の選択も必要です。${advice}`);
  }
  if (status.use === Use.questions) parts.push(`まだ相談と調査だけに使えます。${status.fault.message}`);
  const kind = wider || missing.length > 0 ? 'loosened' : 'gained';
  return impact(kind, parts.join('。'), { target: name, needs: actorOf(status, target, config) });
}

/** Compares a target that both versions define. */
function compareDetails(comparison: Comparison, name: string): SettingsImpact[] {
  const { after, before, config, sameRepository } = comparison;
  const { targets } = definitionOf(before);
  const old = targets[name];
  const now = definitionOf(after).targets[name];
  const about = { target: name };
  const found: SettingsImpact[] = [];

  if (!sameRepository(old.repository, now.repository)) {
    const known = Object.values(targets).some(({ repository }) => sameRepository(repository, now.repository));
    const message = `対象 ${name} の Git が ${old.repository} から ${now.repository} に変わります。以後の作業と PR は、変更後の Git で行います`;
    found.push(impact(known ? 'changed' : 'gained', message, about));
  }
  if (old.branch !== now.branch) {
    const [from, to] = [old, now].map(({ branch }) => branch ?? '既定のブランチ');
    const message = `対象 ${name} の作業を始めるブランチが、${from} から ${to} に変わります`;
    found.push(impact('changed', message, about));
  }
  if (!within(now.allowed_paths, old.allowed_paths)) {
    const earlier = `今は ${listed(old.allowed_paths ?? [])} だけです`;
    const message = `対象 ${name} で、今は変更できない所も変更できるようになります。${describeScope(now)}。${earlier}`;
    found.push(impact('loosened', message, about));
  } else if (!within(old.allowed_paths, now.allowed_paths)) {
    const message = `対象 ${name} の変更できる範囲が狭まります。${describeScope(now)}`;
    found.push(impact('lost', message, about));
  }
  const missing = without(requiredChecks(before, name, config), requiredChecks(after, name, config));
  if (missing.length > 0) {
    const message = `対象 ${name} で必ず行う検証が減ります（${commands(missing)}）`;
    found.push(impact('loosened', message, about));
  }
  return [...found, ...compareEnvironments(comparison, name)];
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

function describeScope({ allowed_paths: paths }: TargetDefinition): string {
  return `変更できるのは${paths === undefined ? 'リポジトリ全体' : ` ${listed(paths)} `}です`;
}
