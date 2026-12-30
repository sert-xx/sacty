import { ApplicationError } from '@sacty/application/errors';
import { validId } from '@sacty/domain/job';

/** Holds the default until the arguments have been parsed. */
export interface Option<T> {
  value: T;
}

interface Reader {
  /** The value of an option that is given without one. */
  alone?: string;
  set: (text: string) => void;
}

/** One or two hyphens. The value follows an equals sign or is the next argument. */
const optionPattern = /^--?([^-=][^=]*)(?:=([\s\S]*))?$/;

/** Asks for the usage of a command instead of running it. */
export class HelpRequest extends Error {}

export function invalid(message: string): ApplicationError {
  return new ApplicationError('invalid', message);
}

/**
 * The options of one command. The argument after a name is always its value,
 * because a note or a reason can start with a hyphen. The last one wins.
 */
export class Options {
  readonly #readers = new Map<string, Reader>();

  /** With a default other than '', an empty value differs from an omitted option. */
  text(name: string, value = ''): Option<string> {
    const option: Option<string> = { value };
    this.#readers.set(name, {
      set: (text) => {
        option.value = text;
      },
    });
    return option;
  }

  integer(name: string): Option<number> {
    const option: Option<number> = { value: 0 };
    this.#readers.set(name, {
      set: (text) => {
        const number = /^[+-]?[0-9]+$/.test(text) ? Number(text) : NaN;
        if (!Number.isSafeInteger(number)) throw invalid(`-${name} は整数で指定してください`);
        option.value = number;
      },
    });
    return option;
  }

  flag(name: string): Option<boolean> {
    const option: Option<boolean> = { value: false };
    this.#readers.set(name, {
      alone: 'true',
      set: (text) => {
        if (text !== 'true' && text !== 'false') {
          throw invalid(`-${name} の値は true または false で指定してください`);
        }
        option.value = text === 'true';
      },
    });
    return option;
  }

  parse(args: readonly string[]): void {
    const rest = [...args];
    for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
      const match = optionPattern.exec(arg);
      if (match === null) throw invalid('余分な引数があります。-help で指定できる項目を確認してください');
      const name = match[1] ?? '';
      const reader = this.#readers.get(name);
      if (reader === undefined) {
        if (isHelp(arg)) throw new HelpRequest();
        throw invalid(`-${name} は指定できません。-help で指定できる項目を確認してください`);
      }
      const inline: string | undefined = match[2];
      const text = inline ?? reader.alone ?? rest.shift();
      if (text === undefined) throw invalid(`-${name} の値を指定してください`);
      reader.set(text);
    }
  }
}

/** Separates the task from the options that follow it. */
export function splitTask(args: readonly string[]): [id: string, options: string[]] {
  const [id = '', ...options] = args;
  if (isHelp(id)) throw new HelpRequest();
  if (!validId(id)) throw invalid('タスク ID を指定してください');
  return [id, options];
}

/** Separates the reference of an artifact, as "task@revision", from the options that follow it. */
export function splitArtifact(command: string, args: readonly string[]): [ref: string, options: string[]] {
  const [ref = '', ...options] = args;
  if (isHelp(ref)) throw new HelpRequest();
  const at = ref.indexOf('@');
  if (at < 0 || !validId(ref.slice(0, at)) || !/^[1-9][0-9]*$/.test(ref.slice(at + 1))) {
    throw invalid(`${command} に ID@版 を指定してください`);
  }
  return [ref, options];
}

function isHelp(arg: string): boolean {
  return /^--?(?:h|help)$/.test(arg);
}
