import { parseJson } from '@sacty/contracts/json';
import { parse as parseToml } from 'smol-toml';

import {
  environmentText,
  Hooks,
  inner,
  isTable,
  parseTable,
  shownPath,
  subagentSettings,
  unreadableText,
  unusedText,
  warnUnused,
} from './findings.js';
import type { CliLayer, Findings, Place } from './findings.js';
import { readRuleFile, RuleFileError } from './rule-file.js';
import type { RuleFile } from './rule-file.js';

const root = 'agents/codex';
export const rulesFolder = `${root}/rules`;
const configFile = `${root}/config.toml`;
const hooksFile = `${root}/hooks.json`;

/** The files that can forbid something. The CLI does not search subfolders for rules. */
export function codexSettings(path: string): boolean {
  return path === configFile || path === hooksFile || /^agents\/codex\/rules\/[^/]+\.rules$/.test(path);
}

/** Settings that limit files, addresses or commands in a way that has no equivalent. */
const limits: ReadonlySet<string> = new Set(['default_permissions', 'permissions', 'rules']);

/** A file that replaces the one with the same path in an earlier layer. */
interface Written {
  place: Place;
  text: string | null;
}

export function readCodex(layers: readonly CliLayer[], findings: Findings): void {
  const hooks = new Hooks(findings);
  let withoutShell: Place | undefined;
  const replaceable = new Map<string, Written>();
  for (const layer of layers) {
    const { files, name: layerName } = layer;
    warnUnused(layer, root, (path) => codexSettings(path) || path === rulesFolder, findings);
    for (const path of Object.keys(files).sort()) {
      if (!codexSettings(path) || path === configFile) continue;
      const later = { place: { source: `${layerName}/${shownPath(path)}` }, text: files[path] };
      const earlier = replaceable.get(path);
      if (earlier !== undefined) warnReplaced(earlier, later, findings);
      replaceable.set(path, later);
    }

    if (!Object.hasOwn(files, configFile)) continue;
    const file: Place = { source: `${layerName}/${configFile}` };
    const settings = parseTable(files[configFile], parseToml);
    if (settings === undefined) {
      findings.block(file, unreadableText);
      continue;
    }
    for (const [name, value] of Object.entries(settings)) {
      const place = inner(file, name);
      if (name === 'hooks') {
        hooks.add(place, value);
      } else if (limits.has(name)) {
        findings.block(place, '再現できない制限です。必要な制限は実行環境で設定してください');
      } else {
        findings.warn(place, unusedSetting(name, value));
      }
      if (name === 'features' && isTable(value) && value.shell_tool !== undefined) {
        withoutShell = value.shell_tool === false ? inner(place, 'shell_tool') : undefined;
      }
    }
  }

  hooks.report();
  if (withoutShell !== undefined) {
    const text = 'シェルなしでは作業対象を読めない工程があるため、この禁止は再現できません';
    findings.block(withoutShell, text);
  }
  // The order is part of what an approval refers to, so it must not depend on a listing.
  for (const path of [...replaceable.keys()].sort()) {
    const written = replaceable.get(path);
    if (written === undefined) continue;
    if (path === hooksFile) readHooks(written, findings);
    else readRules(written, findings);
  }
}

function unusedSetting(name: string, value: unknown): string {
  if (name === 'agents') return subagentSettings(value);
  return name === 'shell_environment_policy' ? environmentText : unusedText;
}

function readHooks({ place, text }: Written, findings: Findings): void {
  const settings = parseTable(text, parseJson);
  if (settings === undefined) {
    findings.block(place, unreadableText);
    return;
  }
  const hooks = new Hooks(findings);
  if (settings.hooks !== undefined) hooks.add(inner(place, 'hooks'), settings.hooks);
  hooks.report();
}

function readRules({ place, text }: Written, findings: Findings): void {
  if (text === null) {
    findings.block(place, unreadableText);
    return;
  }
  let file: RuleFile;
  try {
    file = readRuleFile(text);
  } catch (error) {
    if (!(error instanceof RuleFileError)) throw error;
    const reason = `${error.line} 行目は、読み取れない書き方か、再現できない制限です`;
    findings.block(place, `${reason}。prefix_rule を文字列の一覧だけで書いてください`);
    return;
  }
  if (file.forbidden.length > 0 || file.asks) {
    findings.warn(
      place,
      'Sacty は Codex のコマンド禁止を適用しません。必要な制限は実行環境で設定してください',
      'codex_commands_ignored',
    );
  }
  if (file.grants) findings.warn(place, '許可と、実行ファイルの場所の指定は引き継ぎません');
}

/** The CLI only ever saw the later file, so what the earlier one forbids is lost. */
function warnReplaced(earlier: Written, later: Written, findings: Findings): void {
  const before = forbidden(earlier);
  if (before === undefined) {
    findings.warn(later.place, '同じ名前のファイルが上位の層の設定を置き換えます');
    return;
  }
  const after = forbidden(later);
  if ([...before].every((command) => after?.has(command) === true)) return;
  findings.warn(
    later.place,
    '同じ名前のファイルが上位の層を置き換えます。Sacty は Codex のコマンド禁止を適用しません',
    'codex_commands_ignored',
  );
}

/** Nothing if it is unknown, as for hooks and for a rule that cannot be read. */
function forbidden({ text }: Written): Set<string> | undefined {
  if (text === null) return undefined;
  try {
    return new Set(readRuleFile(text).forbidden.map((command) => JSON.stringify(command)));
  } catch {
    return undefined;
  }
}
