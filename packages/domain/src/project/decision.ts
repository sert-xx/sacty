import type { Environment } from '@sacty/contracts/config';
import type { Option, ToolNeed } from '@sacty/contracts/job';
import type { SelectionMethod } from '@sacty/contracts/task';

import { lookup } from '../policy/shape.js';
import { browserTools, toolName } from './tools.js';
import { versionFits } from './versions.js';

export interface Need extends ToolNeed {
  /**
   * The project does not show which version it installs, and the source says why.
   * A stated version is only a limit then. This is the same for every environment.
   */
  unconfirmed?: true;
}

/** What the work needs from an environment, as far as the project states it. */
export interface Requirements {
  /** For the checks that always run. An environment that is known to lack one of them does not fit. */
  required: Need[];
  /**
   * Stated near the files that may change, or by the CI. A request can do without
   * them, so they exclude nothing and only help to decide between environments.
   */
  likely: Need[];
  /** Test tools that the required checks are known to do without. They are only mentioned. */
  unused?: ToolNeed[];
  /** What could not be established. With any of it, no rule decides. */
  open: string[];
}

export interface ToolMatch {
  /** The tools that the operator has not listed, or only in a version that does not fit. */
  lacking: string[];
  /** What the settings leave open. */
  unknown: string[];
  /** What the project leaves open, about tools that are there and could fit. */
  unconfirmed: string[];
}

/** Either the environment to use or the reasons why the facts do not settle it. */
export type EnvironmentDecision =
  | { name: string; method: Exclude<SelectionMethod, 'agent'>; reason: string; undecided?: never }
  | { name?: never; method?: never; reason?: never; undecided: string[] };

interface Comparison extends ToolMatch {
  name: string;
  context: string;
  /** Whether the operator has listed the tools. */
  stated: boolean;
  /** The lacking tools that no required check uses. */
  unused: string[];
}

type Section = [label: string, items: readonly string[]];

/** The most needs that a sentence for people lists. The survey has all of them. */
const maxListed = 4;

/** Compares what the operator states about an environment with the needs. */
export function matchTools(tools: Environment['tools'], needs: readonly Need[]): ToolMatch {
  const match: ToolMatch = { lacking: [], unknown: [], unconfirmed: [] };
  const entries = Object.entries(tools ?? {}).map(([name, version]) => [toolName(name), version] as const);
  const installed = new Map(entries);
  for (const need of needs) {
    const present = installed.get(need.tool);
    if (tools === undefined) {
      match.unknown.push(describe(need));
    } else if (present === undefined) {
      match.lacking.push(describe(need));
    } else {
      const fits = need.version === undefined || versionFits(need.tool, need.version, present);
      if (fits === false) match.lacking.push(`${describe(need)}に対して登録は ${present}`);
      else if (fits === undefined) match.unknown.push(describe(need));
      else if (need.unconfirmed === true) match.unconfirmed.push(describe(need));
    }
  }
  return match;
}

/**
 * The needs of the places to change that an environment is known not to meet.
 * Only a stated version counts, because a tool without one can be a guess from
 * the name of a file. Browser tools do not count either: whether a change needs
 * them depends on the request, and a check that uses them runs before the change.
 *
 * A need that is only stated above the places counts if the environment lists
 * the tool in another version. Without the tool, it does not: a helper script
 * can be the only sign of it there, and work that does without it has to go on.
 */
export function conflictingNeeds(
  tools: Environment['tools'],
  needs: readonly ToolNeed[],
  above: readonly ToolNeed[] = [],
): string[] {
  const listed = new Set(Object.keys(tools ?? {}).map(toolName));
  const relevant = [...needs, ...above.filter(({ tool }) => listed.has(tool))];
  const certain = relevant.filter(({ tool, version }) => version !== undefined && !browserTools.has(tool));
  return matchTools(tools, certain).lacking;
}

/**
 * Decides between the environments that fit, without a model. The options are in
 * the order of preference, and the first one that has everything is used. An
 * environment without a statement about its tools is not passed over in favor of
 * a later one, because that would treat it as unsuitable. There has to be an
 * option, and a requested environment has to be among them.
 */
export function decideEnvironment(
  options: readonly Option[],
  environments: Readonly<Record<string, Environment>>,
  { required, likely, unused = [], open }: Requirements,
  requested?: string,
): EnvironmentDecision {
  const needs = [...required, ...likely];
  const compared = options.map(({ name, context }): Comparison => {
    const tools = lookup(environments, name)?.tools;
    const { lacking } = matchTools(tools, unused);
    return { name, context, stated: tools !== undefined, ...matchTools(tools, needs), unused: lacking };
  });
  const only = requested === undefined ? compared : compared.filter(({ name }) => name === requested);
  const [first] = only;
  if (first === undefined) throw new Error('選択できる作業環境がありません');
  // Nothing is compared here, so that whatever is not known has to be said.
  const remarks: Section[] = [...sections(first), ['調査では分かりませんでした', open]];
  if (requested !== undefined) {
    return { name: first.name, method: 'requested', reason: explain('依頼時の指定です', remarks) };
  }
  if (only.length === 1) {
    return { name: first.name, method: 'single', reason: explain('候補に残ったのはこの1件です', remarks) };
  }

  // Another context means other rules for the work, which no tool can decide.
  if (compared.some(({ context }) => context !== first.context)) {
    return { undecided: ['候補によって適用する規約が違います'] };
  }
  if (open.length > 0) return { undecided: open };
  if (needs.length === 0) return { undecided: ['必要な道具を示す定義や検証が見つかりません'] };

  const complete = compared.filter(({ lacking }) => lacking.length === 0);
  const unstated = complete.findIndex(({ stated }) => !stated);
  const comparable = unstated < 0 ? complete : complete.slice(0, unstated);
  const fitting = comparable.find(({ unknown }) => unknown.length === 0);
  if (fitting !== undefined) {
    const confirmed = needs.filter(({ unconfirmed }) => unconfirmed !== true).map(describe);
    const start = '必須検証や対象の定義が示す道具がそろう候補のうち、先に登録されたものです';
    const reason = explain(start, [['そろう道具', confirmed], ...sections(fitting)]);
    return { name: fitting.name, method: 'rule', reason };
  }
  if (unstated >= 0) {
    return { undecided: [`${complete[unstated].name} に入っている道具が登録されていません`] };
  }
  const [preferred] = complete;
  // An open question says nothing against the preferred one, unless another one answers it.
  if (preferred !== undefined && !compared.some((option) => answers(option, preferred.unknown))) {
    const start = '条件が同じ候補のうち、先に登録されたものです';
    return { name: preferred.name, method: 'rule', reason: explain(start, sections(preferred)) };
  }
  return { undecided: compared.map((option) => `${option.name}: ${summarize(sections(option))}`) };
}

/** Whether the environment is known to have at least one of the needs. */
function answers({ lacking, unknown }: Comparison, needs: readonly string[]): boolean {
  const unmet = [...lacking, ...unknown];
  // What is lacking can end with the version that is there instead.
  return needs.some((need) => !unmet.some((text) => text.startsWith(need)));
}

function describe({ tool, version, source }: ToolNeed): string {
  return `${tool}${version === undefined ? '' : ` ${version}`}（${source}）`;
}

/** An option never lacks a required tool, so whatever is lacking depends on the request. */
function sections({ lacking, unknown, unconfirmed, unused }: Comparison): Section[] {
  return [
    ['変更する場所によっては次の道具が不足します', lacking],
    ['登録からは確認できません', unknown],
    ['使う版を確認できません', unconfirmed],
    ['必須検証で使わない次の道具はそろっていません', unused],
  ];
}

function explain(start: string, remarks: readonly Section[]): string {
  return [start, summarize(remarks)].filter((text) => text !== '').join('。');
}

function summarize(remarks: readonly Section[]): string {
  const stated = remarks.filter(([, items]) => items.length > 0);
  return stated.map(([label, items]) => `${label}: ${list(items)}`).join('。');
}

function list(items: readonly string[]): string {
  const rest = items.length - maxListed;
  return `${items.slice(0, maxListed).join('、')}${rest > 0 ? `、ほか ${rest} 件` : ''}`;
}
