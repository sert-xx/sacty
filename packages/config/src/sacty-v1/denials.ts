import { isUnusedRule, readCliRules, readsCliFile } from '../cli-rules.js';
import type { CliLayer, CliRules } from '../cli-rules.js';
import { decodeFile, placeOf, pointerText } from './layer.js';
import type { Layer } from './layer.js';
import { usesPath } from './layout.js';

/**
 * Collects what each CLI must not do. Both are fixed together, so that the other
 * one can take over without reading the layers again.
 */
export function readDenials(layers: readonly Layer[]): CliRules {
  const { denials: found, warnings } = readCliRules(layers.map(cliLayer));
  const pointers = new Set(layers.flatMap(pointerPlaces));
  // The readers only know that there is no text. The cause is what people can correct.
  const denials = found.map((denial) =>
    'unenforceable' in denial && pointers.has(denial.source)
      ? { ...denial, unenforceable: `禁止があるかを判断できません。${pointerText}` }
      : denial,
  );
  // A rule that no worker applies has a warning of its own, and must not seem to be in force.
  const applied = denials.filter((denial) => !('rule' in denial && isUnusedRule(denial.rule)));
  const first = applied.find((denial) => !('unenforceable' in denial));
  // A CLI that is stopped anyway needs no advice.
  if (first === undefined || applied.some(({ provider }) => provider !== first.provider)) {
    return { denials, warnings };
  }
  const [name, other] = first.provider === 'claude' ? ['Claude', 'Codex'] : ['Codex', 'Claude'];
  const message = `禁止の指定は ${name} だけに適用します。${other} でも必要なら、${other} 用の設定にも書いてください`;
  return { denials, warnings: [...warnings, { source: first.source, message }] };
}

function pointerPlaces(layer: Layer): string[] {
  const paths = Object.keys(layer.entries).filter((path) => layer.entries[path] === 'pointer');
  return paths.map((path) => placeOf(layer, path));
}

/** Passes on every path. Leaving one out would hide that something may be forbidden. */
function cliLayer({ source, entries }: Layer): CliLayer {
  const files: Record<string, string | null> = {};
  for (const [path, entry] of Object.entries(entries)) {
    if (path.split('/')[0] !== 'agents' || !usesPath(path)) continue;
    const text = typeof entry !== 'string' && readsCliFile(path) ? decodeFile(entry) : undefined;
    files[path] = text ?? null;
  }
  return { name: source, files };
}
