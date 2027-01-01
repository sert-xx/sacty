/** What the CLI settings in the layers of the format sacty-v1 still mean. They are never copied. */
import type { ProviderName } from '@sacty/contracts/config';

import { claudeSettings, readClaude } from './cli-rules/claude.js';
import { codexSettings, readCodex, rulesFolder } from './cli-rules/codex.js';
import { Findings, unreadableText } from './cli-rules/findings.js';
import type { CliLayer, CliRules } from './cli-rules/findings.js';

export { isUnusedRule } from './cli-rules/claude.js';
export type { CliLayer, CliRules } from './cli-rules/findings.js';

const readers = { claude: readClaude, codex: readCodex };

/** Anything else at these paths, such as a link or a missing submodule, could hide a rule. */
const folders: Readonly<Record<ProviderName, readonly string[]>> = {
  claude: ['agents', 'agents/claude'],
  codex: ['agents', 'agents/codex', rulesFolder],
};

/**
 * Whether the text of a file is needed. Every other file below agents/ is only
 * named and must stay closed, because it can hold a credential.
 */
export function readsCliFile(path: string): boolean {
  return path === claudeSettings || codexSettings(path);
}

/**
 * Separates what each CLI must not do from settings without an effect. The
 * layers are in the order in which they apply.
 *
 * A CLI applies a rule only to its own tools. Whoever offers another way to the
 * same file or command, such as a lookup, has to close it as well.
 */
export function readCliRules(layers: readonly CliLayer[]): CliRules {
  const results = (['claude', 'codex'] as const).map((provider) => {
    const findings = new Findings(provider);
    for (const { files, name } of layers) {
      for (const folder of folders[provider]) {
        if (Object.hasOwn(files, folder)) findings.block({ source: `${name}/${folder}` }, unreadableText);
      }
    }
    readers[provider](layers, findings);
    return findings.result();
  });
  return {
    denials: results.flatMap(({ denials }) => denials),
    warnings: results.flatMap(({ warnings }) => warnings),
  };
}
