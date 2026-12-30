import { maxChecks } from '@sacty/contracts/config';
import type { Check, TestSelection } from '@sacty/contracts/job';

import { list } from '../policy/shape.js';
import { short } from '../policy.js';
import { byteLength, maxFiles, safePath } from './files.js';
import { text } from './shape.js';

const areCommands = list(list(text));

/** Applies the same argument limits when settings are read and when they run. */
export function validateChecks(value: unknown): asserts value is string[][] {
  if (!areCommands(value) || value.length === 0 || value.length > maxChecks) {
    throw new Error(`1〜${maxChecks}件の検証コマンドが必要です`);
  }
  for (const command of value) {
    const [program = ''] = command;
    if (command.length > 64 || !short(program, 512)) throw new Error('検証コマンドが不正です');
    if (command.some((argument) => byteLength(argument) > 4096 || argument.includes('\0'))) {
      throw new Error('検証コマンドの引数が不正です');
    }
  }
}

function validCommand(command: readonly string[]): boolean {
  try {
    validateChecks([command]);
    return true;
  } catch {
    return false;
  }
}

/** A measurement runs one program by its absolute, normalized path. */
export function comparisonCommand(command: readonly string[]): boolean {
  const [program = ''] = command;
  const [root, ...parts] = program.split('/');
  return (
    validCommand(command) &&
    root === '' &&
    parts.length > 0 &&
    parts.every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Without a known selection, a passing command says nothing about its tests. */
export function knownSelection(selection: TestSelection | undefined): boolean {
  return selection !== undefined && (selection.count > 0 || (selection.skipped ?? 0) > 0);
}

/** Whether every counted file is also listed. */
export function completeSelection(selection: TestSelection | undefined): boolean {
  return knownSelection(selection) && (selection?.files ?? []).length === selection?.count;
}

function validSelection({ count, skipped = 0, files = [] }: TestSelection): boolean {
  if (count < 0 || count > maxFiles || skipped < 0 || skipped > maxFiles - count) return false;
  if (files.length > 0 && files.length !== count) return false;
  let size = 0;
  let previous = '';
  for (const name of files) {
    size += byteLength(name);
    // The names are sorted, so this also rejects duplicates.
    if (size > 128 * 1024 || !safePath(name) || name <= previous) return false;
    previous = name;
  }
  return true;
}

export function validCheck(check: Check): boolean {
  return (
    (check.test_selection === undefined || validSelection(check.test_selection)) &&
    validCommand(check.command) &&
    check.exit >= 0 &&
    check.exit <= 255 &&
    byteLength(check.output) <= 16_384 &&
    check.duration_ms >= 0
  );
}
