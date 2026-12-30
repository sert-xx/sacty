import { type Option, Options } from './extra/arguments.js';

const namePattern = /^--?([^-=][^=]*)(=)?/;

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
