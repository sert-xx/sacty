import type { EnvironmentRule, References } from '@sacty/contracts/config';

import { mergeReferences } from '../load/context.js';
import { fields, list, named, oneOf, text } from '../load/decode.js';
import type { Decoder } from '../load/decode.js';
import { parseYaml } from '../load/yaml.js';

export interface Selections {
  rules?: string[];
  skills?: string[];
  knowledge?: string[];
}

/** What the YAML files of one Git layer say together. */
export interface Manifest {
  locked: Selections;
  remove: Selections;
  references: Required<References>;
  profiles: Record<string, EnvironmentRule>;
}

const names = list(text);
const selections = fields<Selections>({ rules: names, skills: names, knowledge: names });
const references = fields<References>({ mcp: names, services: names, environments: names });

const context = fields<Pick<Manifest, 'locked' | 'remove'> & { references: References }>({
  locked: selections,
  remove: selections,
  references,
});

// It has no field for an image, a command or a credential. Those belong to the operator.
const environments = fields<References & Pick<Manifest, 'profiles'>>({
  mcp: names,
  services: names,
  environments: names,
  profiles: named(fields<EnvironmentRule>({ description: text, requires: names, recipe: oneOf('prebuilt') })),
});

const skills = fields<Pick<Selections, 'skills'>>({ skills: names });
const directory = fields<Pick<Manifest, 'locked' | 'remove'>>({ locked: skills, remove: skills });

/** Runs one step and names the file or the layer in its error. */
export function locate<T>(place: string, step: () => T): T {
  try {
    return step();
  } catch (error) {
    const reason = error instanceof Error ? error.message : '内容が不正です';
    throw new Error(`${place}: ${reason}`, { cause: error });
  }
}

function decode<T>(name: string, source: string | undefined, decoder: Decoder<Partial<T>>): Partial<T> {
  if (source === undefined) return {};
  return decoder(
    locate(name, () => parseYaml(source)),
    name,
  );
}

export function readManifest(files: Readonly<Record<string, string>>): Manifest {
  const file = (name: string): string | undefined => files[name];
  const main = decode('context.yaml', file('context.yaml'), context);
  const tools = decode('tools/mcp.yaml', file('tools/mcp.yaml'), references);
  const name = 'environments/references.yaml';
  const { profiles = {}, ...selected } = decode(name, file(name), environments);
  // A described environment is also a selected one.
  const described: References = { environments: Object.keys(profiles).sort() };
  const added: References[] = [tools, selected, described];
  return {
    locked: main.locked ?? {},
    remove: main.remove ?? {},
    references: added.reduce<Required<References>>(
      (all, one) => mergeReferences(all, one),
      mergeReferences(main.references ?? {}, {}),
    ),
    profiles,
  };
}

/** A local directory can only protect or remove its skills. */
export function readDirectoryManifest(source: string | undefined): { locked: string[]; remove: string[] } {
  const { locked, remove } = decode('context.yaml', source, directory);
  return { locked: locked?.skills ?? [], remove: remove?.skills ?? [] };
}
