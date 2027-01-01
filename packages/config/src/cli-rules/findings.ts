import type { Denial, ProviderName } from '@sacty/contracts/config';
import type { ContextWarning } from '@sacty/contracts/task';

import { listed } from '../sacty-v1/layer.js';

/** What one layer holds for the CLIs. */
export interface CliLayer {
  /** Starts the source of everything that is found in the layer. */
  name: string;
  /**
   * The text of every file below agents/ by its path in the layer. Null marks a
   * file that was not read. That stops the CLI if the file can forbid something.
   */
  files: Readonly<Record<string, string | null>>;
}

export interface CliRules {
  /** In force only where the caller applies them. An unenforceable one stops its CLI. */
  denials: Denial[];
  warnings: ContextWarning[];
}

/** A file of a layer, or one setting in it. */
export interface Place {
  source: string;
  setting?: string;
}

export const unusedText = '引き継ぎません。モデル、認証、接続先、権限は運用設定で決めます';
/** Nothing passes on a variable, so a script that reads one could give another result unnoticed. */
export const environmentText =
  '引き継ぎません。この環境変数の設定は、担当にもスキルのスクリプトにも効かないため、スクリプトの結果が変わることがあります。運用設定にも代わりの項目はありません。必要な値は、引数かスキルの中のファイルから読むようにスクリプトを直してください。秘密の値は規約の Git に書かないでください';
export const unreadableText =
  '内容を読み取れず、禁止があるかを判断できません。書式と、通常のファイルであることを確認してください';

/** Collects what the layers mean for one CLI. A text never quotes a value, which can be a secret. */
export class Findings {
  readonly #provider: ProviderName;
  readonly #known = new Set<string>();
  readonly #denials: Denial[] = [];
  readonly #warnings: ContextWarning[] = [];

  constructor(provider: ProviderName) {
    this.#provider = provider;
  }

  /** The first layer that forbids something stays its source. */
  deny(denial: Denial): void {
    const content = JSON.stringify({ ...denial, source: '' });
    if (this.#known.has(content)) return;
    this.#known.add(content);
    this.#denials.push(denial);
  }

  /** Something may be forbidden that cannot be reproduced. */
  block(place: Place, text: string): void {
    this.#denials.push({
      provider: this.#provider,
      source: place.source,
      unenforceable: message(place, text),
    });
  }

  warn(place: Place, text: string, code?: ContextWarning['code']): void {
    this.#warnings.push({ source: place.source, message: message(place, text), ...(code && { code }) });
  }

  result(): CliRules {
    return { denials: this.#denials, warnings: this.#warnings };
  }
}

function message({ setting }: Place, text: string): string {
  return setting === undefined ? text : `${setting}: ${text}`;
}

/** Names a setting inside of another one. A name with digits or signs could be a pasted secret. */
export function inner({ source, setting }: Place, name: string): Place {
  const shown = /^[A-Za-z_]{1,48}$/.test(name) ? name : '（表示できない項目）';
  return { source, setting: setting === undefined ? shown : `${setting}.${shown}` };
}

/** A map of settings. A date in TOML is an object too, but holds no settings. */
export function isTable(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

/** Nothing if the text is not a map of settings. The original error would quote the text. */
export function parseTable(
  text: string | null,
  parse: (text: string) => unknown,
): Record<string, unknown> | undefined {
  if (text === null) return undefined;
  try {
    const value = parse(text);
    return isTable(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const instructions = 'この場所の規約は渡しません。必要な内容は rules.md か rules/ に書いてください';
const skills = 'この場所のスキルは渡しません。層の直下の skills/ に置いてください';
const credentials = '認証情報は読み取りません。Git に登録されている場合は、取り除いて無効にしてください';
const hints: ReadonlyMap<string, string> = new Map([
  ['agents/claude/CLAUDE.md', instructions],
  ['agents/claude/rules', instructions],
  ['agents/codex/AGENTS.md', instructions],
  ['agents/codex/AGENTS.override.md', instructions],
  ['agents/claude/skills', skills],
  ['agents/codex/skills', skills],
  ['agents/claude/.credentials.json', credentials],
  ['agents/claude/.claude.json', credentials],
  ['agents/codex/auth.json', credentials],
]);

/** One warning per entry of the folder, because an entry can hold many files. */
export function warnUnused(
  { files, name }: CliLayer,
  root: string,
  used: (path: string) => boolean,
  findings: Findings,
): void {
  const unused = new Map<string, string[]>();
  for (const path of Object.keys(files).sort()) {
    if (!path.startsWith(`${root}/`) || used(path)) continue;
    const folder = path.split('/').slice(0, 3).join('/');
    // The folder itself is in use, so only the exact file is meaningful here.
    const entry = folder === 'agents/codex/rules' ? path : folder;
    const paths = unused.get(entry) ?? [];
    paths.push(path);
    unused.set(entry, paths);
  }
  for (const [entry, paths] of unused) {
    const text =
      entry === `${root}/agents`
        ? subagentFiles(entry, paths)
        : (hints.get(entry) ?? 'このファイルは引き継ぎません');
    findings.warn({ source: `${name}/${shownPath(entry)}` }, text);
  }
}

const procedures = '必要な手順は、スキルとして層の直下の skills/ に用意してください';

/** Only the paths are known, because the definitions stay closed. */
function subagentFiles(folder: string, paths: readonly string[]): string {
  const definitions = paths.filter((path) => /\.(?:md|toml)$/.test(path));
  const names = definitions.map((path) => path.slice(folder.length + 1));
  const detail = names.length === 0 ? '' : `（${listed(names)}）`;
  return `この場所のサブエージェントは渡しません${detail}。${procedures}`;
}

/** Only a table defines a subagent. The other values limit how many of them run. */
export function subagentSettings(value: unknown): string {
  const settings = isTable(value) ? Object.entries(value) : [];
  const names = settings.filter(([, content]) => isTable(content)).map(([name]) => name);
  if (names.length === 0) return unusedText;
  // A name with digits could be a pasted secret, as for any other setting.
  const visible = names.map((name) => (/^[A-Za-z_-]{1,48}$/.test(name) ? name : '（表示できない項目）'));
  return `引き継ぎません。サブエージェント（${listed(visible)}）の${procedures}`;
}

export function shownPath(path: string): string {
  if (/^[^\p{C}\p{Zl}\p{Zp}]{1,160}$/u.test(path)) return path;
  return `${path.split('/').slice(0, 2).join('/')}/（表示できない名前）`;
}

/** These cannot decide whether an operation may happen. An unknown event might. */
const harmlessEvents: ReadonlySet<string> = new Set([
  'Notification',
  'PostCompact',
  'PostToolUse',
  'PostToolUseFailure',
  'PreCompact',
  'SessionEnd',
  'SessionStart',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
]);

/** The hooks of all layers. A later layer replaces those of the same event. */
export class Hooks {
  readonly #events = new Map<string, Place>();
  readonly #findings: Findings;

  constructor(findings: Findings) {
    this.#findings = findings;
  }

  add(place: Place, value: unknown): void {
    if (!isTable(value)) {
      this.#findings.block(place, unreadableText);
      return;
    }
    for (const [event, groups] of Object.entries(value)) {
      if (!Array.isArray(groups)) this.#findings.block(inner(place, event), unreadableText);
      else if (groups.length === 0) this.#events.delete(event);
      else this.#events.set(event, inner(place, event));
    }
  }

  report(enabled = true): void {
    for (const [event, place] of this.#events) {
      if (enabled && !harmlessEvents.has(event)) {
        this.#findings.block(
          place,
          '操作の可否を決める hooks は実行できず、同じ制限を再現できません。不要なら取り除き、必要な禁止は権限の設定に書いてください',
        );
      } else {
        this.#findings.warn(place, 'hooks は実行しません');
      }
    }
  }
}
