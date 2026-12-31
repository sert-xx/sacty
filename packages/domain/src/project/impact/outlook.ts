import type { Config } from '@sacty/contracts/config';
import type { FixedDefinition, ProjectDefinition, ProjectFault } from '@sacty/contracts/project';
import type { SettingsImpact } from '@sacty/contracts/project-edit';
import type { ContextSnapshot } from '@sacty/contracts/task';

import { holdsCredential } from '../credential.js';
import type { GitRules } from '../source.js';

export type Guidance = Pick<ContextSnapshot, 'record' | 'stages' | 'versions'>;

/**
 * One version of a definition with what the settings in force make of it. The
 * projects port returns this form, so that a change is judged by the same
 * reading that people know from the preview.
 */
export interface DefinitionOutlook {
  definition: Pick<FixedDefinition, 'definition' | 'url'>;
  warnings?: readonly string[];
  /** Targets that no request can use, including those with an error in the definition. */
  faults: Readonly<Record<string, ProjectFault>>;
  /** Targets that only a question can use. */
  read_only?: Readonly<Record<string, ProjectFault>>;
  /** The permitted environments of every other target. */
  environments?: Readonly<Record<string, string[]>>;
  guidance: { snapshot: Guidance; fault?: never } | { snapshot?: never; fault: ProjectFault };
  fault?: never;
}

/** A definition that nobody can use as a whole. */
export interface BrokenDefinition {
  fault: ProjectFault;
}

export interface ImpactSettings {
  config: Pick<Config, 'agents' | 'backends' | 'defaults' | 'environments'>;
  sameRepository: GitRules['sameRepository'];
}

/** What one comparison has found. */
export interface Findings {
  impacts: SettingsImpact[];
  /** Why something that works now would stop. Only these can refuse a change. */
  stops: string[];
}

export function definitionOf({ definition }: DefinitionOutlook): ProjectDefinition {
  return definition.definition;
}

/** Who can correct a fault. Nobody can if Git just did not answer. */
export function actorFor({ code }: ProjectFault): SettingsImpact['needs'] {
  if (code === 'unreachable') return undefined;
  return code === 'forbidden' ? 'operator' : 'editor';
}

/** Leaves out the field instead of setting it to undefined, because an impact is compared and shown as it is. */
export function impact(
  kind: SettingsImpact['kind'],
  message: string,
  { needs, target }: Pick<SettingsImpact, 'needs' | 'target'> = {},
): SettingsImpact {
  return { kind, ...(target !== undefined && { target }), message, ...(needs !== undefined && { needs }) };
}

/** The first items of a list, so that a message stays short. */
export function listed(items: readonly string[]): string {
  const first = items.slice(0, 3).map(visible).join('、');
  return items.length > 3 ? `${first} ほか ${items.length - 3} 件` : first;
}

/** The text of the definition can hold a credential by mistake, and a message is shown without its text. */
export function visible(text: string): string {
  return holdsCredential(text) ? '（表示できない値）' : text;
}
