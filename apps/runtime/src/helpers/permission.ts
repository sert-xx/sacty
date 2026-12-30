/**
 * Decides whether the helpers of the skills may be offered under the
 * prohibitions of a project.
 *
 * A rule for commands covers what a worker starts directly, never what a
 * trusted program does on its own. So one for another command leaves the
 * helpers alone. One for a helper, for a program that starts it, for a shell or
 * for every command keeps all of them out, and so does one that cannot be read.
 * Only names are compared. What a helper contains is not judged.
 */
import { basename } from 'node:path';

import type { Denial } from '@sacty/contracts/config';
import type { File, Files } from '@sacty/contracts/worktree';
import { fileData, nameKey } from '@sacty/domain/job/files';
import { readProhibitions, type Restricted } from '@sacty/domain/job/prohibitions';

import { helperServer, helperTool } from '../invocation/provider.js';
import { programs } from './run.js';

const shells: ReadonlySet<string> = new Set(['ash', 'bash', 'csh', 'dash', 'fish', 'ksh', 'sh', 'tcsh', 'zsh']);

/** They start the program that is named somewhere in their arguments. */
const starters: ReadonlySet<string> = new Set([
  'busybox',
  'command',
  'doas',
  'env',
  'eval',
  'exec',
  'nice',
  'nohup',
  'setsid',
  'stdbuf',
  'sudo',
  'time',
  'timeout',
  'xargs',
]);

interface Helper {
  file: string;
  folders: string[];
  /** Everything that starts with the helper. Not set if its first line cannot be read. */
  started: string[] | undefined;
}

/** `pack` has the files of the helpers. Without it, no rule for commands can be judged. */
export function allowsHelpers(worker: Restricted, pack: Files | undefined): boolean {
  const { paths, refusal } = readProhibitions(worker);
  // A helper can reach every path of the container.
  if (refusal !== undefined || paths.some(({ host }) => host)) return false;
  const rules = (worker.context.denials ?? [])
    .filter(({ provider }) => provider === worker.agent.provider)
    .map(forbiddenWords)
    .filter((words) => words !== undefined);
  if (pack === undefined) return rules.length === 0;
  const helpers = programs(pack).map((path) => identify(path, pack[path]));
  return !rules.some((words) => concerns(words, helpers));
}

/**
 * The words of a forbidden command, or nothing if the rule is about something
 * else. An empty list can stand for any command.
 */
function forbiddenWords(denial: Denial): string[] | undefined {
  if ('unenforceable' in denial) return [];
  if ('command' in denial) return denial.command;
  const [, tool = '', detail = ''] = /^([^(]*)(?:\((.*)\))?$/s.exec(denial.rule.trim()) ?? [];
  if (coversHelperTool(tool)) return [];
  if (tool.toLowerCase() !== 'bash') return undefined;
  // Several commands in one rule would need the grammar of a shell.
  if (/[|&;()`\n]/.test(detail)) return [];
  const command = detail.trim().replace(/(?::\*|\s\*+)$/, '');
  return command.trim().split(/\s+/);
}

/** A rule for a server covers its tools as well. */
function coversHelperTool(rule: string): boolean {
  if (!rule.startsWith('mcp__')) return false;
  const pattern = rule.replaceAll('.', '\\.').replace(/\*+/g, '.*');
  return new RegExp(`^${pattern}(?:__.*)?$`, 'i').test(`mcp__${helperServer}__${helperTool}`);
}

function identify(path: string, file: File): Helper {
  const parts = nameKey(path).split('/');
  const [line] = fileData(file).toString('latin1').split('\n', 1);
  const own = programName(path);
  // Any other program starts without an interpreter.
  const interpreter = line.startsWith('#!') ? startedBy(line.slice(2).trim().split(/\s+/)) : [];
  return {
    file: parts.at(-1) ?? '',
    folders: parts.slice(0, -1),
    started: interpreter && [own, ...interpreter],
  };
}

function concerns(words: readonly string[], helpers: readonly Helper[]): boolean {
  const forbidden = startedBy(words);
  if (forbidden === undefined || forbidden.some((name) => shells.has(name))) return true;
  const [first] = words;
  const text = nameKey(words.join(' '));
  return helpers.some(({ file, folders, started }) => {
    if (started === undefined || started.some((name) => forbidden.includes(name))) return true;
    // Another program can be told to run the same file. A bare word could be anything.
    if (text.includes(`/${file}`) || (file.includes('.') && text.includes(file))) return true;
    // A prefix may be meant for everything below a folder.
    return /^[^/]+\//.test(first) && folders.includes(nameKey(basename(first)));
  });
}

/** The names of all programs that a command line may start, or nothing if they cannot be told. */
function startedBy([first = '', ...rest]: readonly string[]): string[] | undefined {
  const name = programName(first);
  if (name === '' || first.endsWith('/') || !/^[\w./~][\w./~+-]*$/.test(first)) return undefined;
  if (!starters.has(name)) return [name];
  // The options decide which word is the program, so each of them may be it.
  // One that is joined to its option, as in "env -Snode", would be missed.
  const readable = rest.every(
    (word) => /^[\w./~+=:,@%-]+$/.test(word) && !/^-(?:\w*S.|-s(?:p.*)?=)/.test(word),
  );
  if (!readable) return undefined;
  return [name, ...rest.filter((word) => !word.startsWith('-')).map(programName)];
}

/** Equal for the usual spellings of one program, such as "/usr/bin/python3.12" and "python". */
function programName(written: string): string {
  const name = nameKey(basename(written)).replace(/[\d.]+$/, '');
  return name === 'nodejs' ? 'node' : name;
}
