import { parseJson } from '@sacty/contracts/json';

import {
  environmentText,
  Hooks,
  inner,
  isTable,
  parseTable,
  unreadableText,
  unusedText,
  warnUnused,
} from './findings.js';
import type { CliLayer, Findings, Place } from './findings.js';

const root = 'agents/claude';
export const claudeSettings = `${root}/settings.json`;

export function readClaude(layers: readonly CliLayer[], findings: Findings): void {
  const hooks = new Hooks(findings);
  let hooksEnabled = true;
  let sandbox: string | undefined;
  for (const layer of layers) {
    const { files, name: layerName } = layer;
    warnUnused(layer, root, (path) => path === claudeSettings, findings);
    if (!Object.hasOwn(files, claudeSettings)) continue;
    const file: Place = { source: `${layerName}/${claudeSettings}` };
    const settings = parseTable(files[claudeSettings], parseJson);
    if (settings === undefined) {
      findings.block(file, unreadableText);
      continue;
    }
    for (const [name, value] of Object.entries(settings)) {
      const place = inner(file, name);
      switch (name) {
        case '$schema':
          break;
        case 'permissions':
          readPermissions(place, value, findings);
          break;
        case 'hooks':
          hooks.add(place, value);
          break;
        case 'disableAllHooks':
          hooksEnabled = value !== true;
          break;
        case 'sandbox': {
          const enabled = isTable(value) ? (value.enabled ?? sandbox !== undefined) : undefined;
          if (typeof enabled !== 'boolean') findings.block(place, unreadableText);
          else if (!enabled) sandbox = undefined;
          else sandbox ??= file.source;
          findings.warn(
            place,
            'コマンドの隔離は再現できません。有効な場合は、すべてのコマンドを禁止として扱います',
          );
          break;
        }
        case 'env':
          findings.warn(place, environmentText);
          break;
        default:
          findings.warn(place, unusedText);
      }
    }
  }
  hooks.report(hooksEnabled);
  // It only ever limited commands. Without it, none of them may run.
  if (sandbox !== undefined) findings.deny({ provider: 'claude', source: sandbox, rule: 'Bash' });
}

function readPermissions(place: Place, value: unknown, findings: Findings): void {
  if (!isTable(value)) {
    findings.block(place, unreadableText);
    return;
  }
  for (const [name, content] of Object.entries(value)) {
    const list = inner(place, name);
    switch (name) {
      case 'deny':
      case 'ask':
        deny(list, content, findings);
        if (name === 'ask' && Array.isArray(content) && content.length > 0) {
          findings.warn(list, '実行中に確認する人がいないため、禁止として扱います');
        }
        break;
      case 'additionalDirectories':
      case 'allow':
      case 'defaultMode':
      case 'disableAutoMode':
      case 'disableBypassPermissionsMode':
        findings.warn(list, unusedText);
        break;
      default:
        findings.block(list, '禁止かどうかを判断できない項目です。項目名を確認してください');
    }
  }
}

function deny(list: Place, content: unknown, findings: Findings): void {
  if (!Array.isArray(content)) {
    findings.block(list, unreadableText);
    return;
  }
  let absolute = false;
  let unused = false;
  for (const [index, written] of content.entries()) {
    const rules = typeof written === 'string' ? reproduced(written.trim()) : undefined;
    if (rules === undefined) {
      const text = '再現できない禁止です。対象の道具、または作業対象からの相対パスで書き直してください';
      findings.block({ ...list, setting: `${list.setting}[${index + 1}]` }, text);
      continue;
    }
    for (const rule of rules) findings.deny({ provider: 'claude', source: list.source, rule });
    absolute ||= rules.every((rule) => /^(?:Read|Edit)\(\/\//.test(rule));
    unused ||= rules.some(isUnusedRule);
  }
  if (absolute) {
    findings.warn(
      list,
      '絶対パス（//）の禁止は、実行先の同じ場所だけに効きます。作業対象のファイルは相対パスで書いてください',
    );
  }
  if (unused) {
    findings.warn(
      list,
      'ホーム（~/）と親フォルダー（../）の禁止は使いません。CLI にも渡さないため、実行先では効きません。作業対象のファイルは相対パスで、実行先のほかの場所は // で始まる絶対パスで書いてください',
    );
  }
}

/**
 * Whether a rule is about the home or the neighbours of the original project. It
 * stays in the record, but no worker applies it.
 */
export function isUnusedRule(rule: string): boolean {
  return /^(?:Read|Edit)\((?:~|\.\.)(?:\/|\)$)/.test(rule);
}

/**
 * The rules that forbid the same in a uniform notation, or nothing if that is
 * not possible. A path without a prefix is relative to the workspace.
 */
function reproduced(rule: string): string[] | undefined {
  const [, name = '', written = ''] = /^([^\s()]+)(?:\((.*)\))?$/s.exec(rule) ?? [];
  const detail = written.trim();
  const whole = detail === '' || detail === '*' || detail === '**';
  // The names are exact for the CLI. A different case still shows the intention.
  switch (name.toLowerCase()) {
    case 'read':
      return whole ? ['Read'] : paths('Read', detail);
    case 'glob':
      return whole ? ['Glob'] : paths('Read', detail);
    case 'grep':
      return whole ? ['Grep'] : paths('Read', detail);
    case 'edit':
      return whole ? ['Edit'] : paths('Edit', detail);
    // Files can still be edited without it, but its paths apply to every editor.
    case 'write':
      return whole ? ['Write'] : paths('Edit', detail);
    case 'multiedit':
    case 'notebookedit':
      return whole ? [name] : paths('Edit', detail);
    case 'bash':
      return [whole ? 'Bash' : `Bash(${detail})`];
    // Skills arrive as files, so no tool could be withheld.
    case 'skill':
    case '':
      return undefined;
    default:
      // No other tool is ever offered, so its details do not matter.
      return name.includes('*') && !name.startsWith('mcp__') ? undefined : [name];
  }
}

/** Reads the notation of .gitignore with the additional prefixes of the CLI. */
function paths(tool: 'Read' | 'Edit', written: string): string[] | undefined {
  if (written.startsWith('!')) return undefined;
  if (written.startsWith('//')) {
    const pattern = written.slice(2);
    const [first] = pattern.split('/');
    // It matches everywhere, and the workspace is somewhere.
    if (first === '**') return [`${tool}(${written})`, `${tool}(${pattern})`];
    return first === '' || /[*?[]/.test(first) ? undefined : [`${tool}(${written})`];
  }
  if (written.startsWith('~/') || written.startsWith('../')) return [`${tool}(${written})`];
  const pattern = written.replace(/^(?:\.?\/)+/, '');
  if (pattern.split('/').includes('..')) return undefined;
  return [pattern === '' || pattern === '.' ? `${tool}(**)` : `${tool}(${pattern})`];
}
