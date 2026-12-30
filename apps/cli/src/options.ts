import { invalid, type Option, Options } from './extra/arguments.js';

const namePattern = /^--?([^-=][^=]*)(=)?/;

/**
 * An empty value often comes from an unset variable of a script. Without an
 * error, the work could start elsewhere or without the requested comparison.
 */
export function stated(name: string, [value, ...others]: readonly string[]): string | undefined {
  if (value === '' || others.length > 0) throw invalid(`-${name} には空でない値を1回だけ指定してください`);
  return value;
}

/** Adds options that can repeat, and options in front of the name of a command. */
export class CommandOptions extends Options {
  readonly #flags = new Set<string>();
  readonly #lists = new Map<string, () => void>();

  override flag(name: string): Option<boolean> {
    this.#flags.add(name);
    return super.flag(name);
  }

  /** Keeps every value in the given order. */
  list(name: string): Option<string[]> {
    const latest = this.text(name);
    const all: Option<string[]> = { value: [] };
    this.#lists.set(name, () => {
      all.value.push(latest.value);
    });
    return all;
  }

  override parse(args: readonly string[]): void {
    const rest = this.parseLeading(args);
    // Refuses the first argument that is not an option.
    if (rest.length > 0) super.parse(rest);
  }

  /** Returns everything from the first argument that is not an option. */
  parseLeading(args: readonly string[]): string[] {
    const rest = [...args];
    for (;;) {
      const [, name, inline] = namePattern.exec(rest[0] ?? '') ?? [];
      if (name === undefined) return rest;
      const alone = inline !== undefined || this.#flags.has(name);
      super.parse(rest.splice(0, alone ? 1 : 2));
      this.#lists.get(name)?.();
    }
  }
}
