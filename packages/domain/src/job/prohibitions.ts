/**
 * What the rules of a project forbid to one CLI. The runtime decides with it
 * what a worker receives, and the controller which quotes it adopts.
 *
 * These are instructions of a project and no security boundary. The permission
 * system of a CLI misses some notations and everything that a started program
 * does. A prohibition of a file or a tool therefore only counts as kept if it is
 * not there, or if the result is checked afterwards. Pinned command rules in
 * older tasks must stop shell work. The runtime never installs them.
 */
import type { Denial, Material } from '@sacty/contracts/config';
import type { Request } from '@sacty/contracts/job';

import { short } from '../policy.js';

/** A worker with the guidance that it follows. */
export type Restricted = Pick<Request, 'agent'> & { context: Pick<Material, 'denials'> };

export interface PathRule {
  tool: 'Read' | 'Edit';
  /** An absolute path of the container. Every other rule is about the workspace. */
  host: boolean;
  /** The pattern from its root. Two asterisks stand for any number of directories. */
  segments: readonly string[];
  /** Also matches everything below a directory. Paths have no leading slash. */
  expression: RegExp;
}

export interface Prohibitions {
  /** Why this CLI cannot be used at all. */
  refusal?: string;
  /** Tools of Claude Code that must not be offered. */
  tools: Set<string>;
  /** Legacy command prefixes. Codex cannot start shell work with these in a pinned request. */
  commands: string[][];
  paths: PathRule[];
}

/** The place of the guide in a consultation. It only exists in the frozen text, not on a disk. */
export const consultationGuide = '/guide';

/** Never throws, so that the files can be selected before the start is decided. */
export function readProhibitions({ agent, context }: Restricted): Prohibitions {
  const found: Prohibitions = { tools: new Set(), commands: [], paths: [] };
  for (const denial of context.denials ?? []) {
    if (denial.provider !== agent.provider) continue;
    const problem = add(denial, found);
    if (problem === undefined) continue;
    const reason = `${denial.source}: ${problem}`;
    return { ...found, refusal: short(reason, 300) ? `${reason}。` : '再現できない禁止があります。' };
  }
  return found;
}

/** Only requests accepted before the switch to image-provided rules carry these. */
export const legacyCommands =
  '以前の依頼にあるコマンド禁止は再現できません。必要な制限を実行環境で設定し、新しく依頼してください。';

/** The legacy explanation already contains its own remedy. This affects display only. */
export function projectAdvice(reasons: readonly string[], advice: string): string {
  return reasons.some((reason) => reason.endsWith(legacyCommands)) ? '' : advice;
}

/** The worker must not see the file of the project, wherever its content would come from. */
export function hides({ paths }: Prohibitions, name: string): boolean {
  return paths.some((rule) => rule.tool === 'Read' && covers(rule, name));
}

/** Includes files that the worker cannot see, because it could overwrite them unknowingly. */
export function forbidsChange(worker: Restricted, name: string): boolean {
  return readProhibitions(worker).paths.some((rule) => covers(rule, name));
}

/** Whether an absolute rule applies to a path of the container. What cannot be read cannot be edited either. */
export function closes({ paths }: Prohibitions, tool: PathRule['tool'], path: string): boolean {
  const rules = paths.filter((rule) => rule.host && (rule.tool === 'Read' || rule.tool === tool));
  return rules.some(({ expression }) => expression.test(path.slice(1)));
}

/**
 * Keeps the entries that a consultation can have read. `files` has the files of
 * the project by their path, or those of the packed skills by their path in the
 * pack. A rule for the workspace does not apply to a skill.
 */
export function consultable<T>(
  prohibitions: Prohibitions,
  files: Readonly<Record<string, T>>,
  origin: 'project' | 'pack',
): Record<string, T> {
  const { refusal, tools } = prohibitions;
  // One tool reads and searches all of them, so either prohibition takes it away.
  if (refusal !== undefined || tools.has('Read') || tools.has('Grep')) return {};
  const forbidden = (name: string): boolean =>
    origin === 'project'
      ? hides(prohibitions, name)
      : closes(prohibitions, 'Read', `${consultationGuide}/${name}`);
  return Object.fromEntries(Object.entries(files).filter(([name]) => !forbidden(name)));
}

function covers({ expression, host }: PathRule, name: string): boolean {
  return !host && expression.test(name.normalize('NFC'));
}

const unreadable = '読み取れない書き方の禁止があります';

/** A Claude rule for a server covers its tools as well. */
export function coversMcpTool(rule: string, server: string, tool: string): boolean {
  const name = rule.trim().split('(', 1)[0];
  if (!/^mcp__[\w.*-]+$/i.test(name)) return false;
  const pattern = name.replaceAll('.', '\\.').replace(/\*+/g, '.*');
  return new RegExp(`^${pattern}(?:__.*)?$`, 'i').test(`mcp__${server}__${tool}`);
}

/** Returns what a person has to know if the prohibition cannot be kept. */
function add(denial: Denial, found: Prohibitions): string | undefined {
  if ('unenforceable' in denial) return denial.unenforceable;
  if ('command' in denial) {
    found.commands.push(denial.command);
    return undefined;
  }
  const [, name = '', detail = ''] = /^(\w+|mcp__[\w.*-]+)(?:\((.*)\))?$/s.exec(denial.rule.trim()) ?? [];
  const written = detail.trim();
  switch (name.toLowerCase()) {
    case 'read':
      return addPath('Read', written, ['Read'], found);
    case 'glob':
    case 'grep':
      return addPath('Read', written, ['Glob', 'Grep'], found);
    case 'edit':
      return addPath('Edit', written, ['Edit'], found);
    // The CLI ignores a path in a rule for this tool. Only a rule for Edit covers every editor.
    case 'write':
      return addPath('Edit', written, ['Write'], found);
    case 'multiedit':
    case 'notebookedit':
      return addPath('Edit', written, [], found);
    // Skills arrive as files, so there is no tool that could be left out.
    case 'skill':
    case '':
      return unreadable;
    default:
      // The runtime checks its MCP tools separately.
      return undefined;
  }
}

/**
 * Reads the notation of .gitignore with the prefixes of Claude Code. A rule for
 * every path takes the tools in `whole` away instead.
 */
function addPath(
  tool: PathRule['tool'],
  written: string,
  whole: readonly string[],
  found: Prohibitions,
): string | undefined {
  // The home and the neighbours of the original project never reach the container.
  if (/^(?:~|\.\.)(?:\/|$)/.test(written)) return undefined;
  const parts = written
    .normalize('NFC')
    .split('/')
    .filter((part) => part !== '' && part !== '.');
  // The meaning of these characters differs between tools, and a guess could miss a file.
  if (parts.includes('..') || /[\\[\]{}()!#\p{C}]/u.test(written)) return unreadable;
  const segments = parts.filter((part, i) => part !== '**' || parts[i - 1] !== '**');
  if (/^(?:(?:\*\*\/)?\*{1,2})?$/.test(segments.join('/'))) {
    for (const name of whole) found.tools.add(name);
    return undefined;
  }
  const host = written.startsWith('//');
  if (host) found.paths.push(pathRule(tool, true, segments));
  if (!host || segments[0] === '**') {
    // Without a slash inside, a name applies at any depth.
    found.paths.push(pathRule(tool, false, segments.length === 1 ? ['**', ...segments] : segments));
  }
  return undefined;
}

function pathRule(tool: PathRule['tool'], host: boolean, segments: readonly string[]): PathRule {
  const source = segments.map((segment, i) => {
    const last = i === segments.length - 1;
    if (segment === '**') return last ? '.+' : '(?:.*/)?';
    const text = segment
      .replace(/[.+^$|]/g, '\\$&')
      .replace(/\*+/g, '[^/]*')
      .replace(/\?/g, '[^/]');
    return last ? text : `${text}/`;
  });
  return { tool, host, segments, expression: new RegExp(`^${source.join('')}(?:/.*)?$`, 'iu') };
}
