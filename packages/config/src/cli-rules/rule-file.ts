type Value = string | Value[];

interface Token {
  kind: 'name' | 'text' | 'sign';
  text: string;
  line: number;
}

export interface RuleFile {
  /** Prefixes in both forbidden and prompt rules, for reporting unused restrictions. */
  forbidden: string[][];
  /** Whether any of these prefixes asks for confirmation. */
  asks: boolean;
  /** Whether the file holds something that only grants or describes. */
  grants: boolean;
}

/** Gives the line only, because a rule can hold a secret. */
export class RuleFileError extends Error {
  readonly line: number;

  constructor(line: number) {
    super(`ルールのファイルの ${line} 行目を読み取れません`);
    this.line = line;
  }
}

const parameters: ReadonlyMap<string, readonly string[]> = new Map([
  ['prefix_rule', ['pattern', 'decision', 'match', 'not_match', 'justification']],
  ['network_rule', ['host', 'protocol', 'decision', 'justification']],
  ['host_executable', ['name', 'paths']],
]);

/**
 * Reads the rules of Codex. The format is a programming language, of which only
 * calls with literal values are accepted. Guessing the effect of anything else
 * could lose a rule, so it is an error.
 */
export function readRuleFile(text: string): RuleFile {
  const parser = new Parser(tokens(text));
  const file: RuleFile = { forbidden: [], asks: false, grants: false };
  for (let call = parser.call(); call !== undefined; call = parser.call()) {
    const { fields, line, name } = call;
    const decision = fields.get('decision') ?? 'allow';
    if (name === 'host_executable' || decision === 'allow') {
      file.grants = true;
      continue;
    }
    // A forbidden address would need a network filter.
    if (name !== 'prefix_rule' || (decision !== 'forbidden' && decision !== 'prompt')) {
      throw new RuleFileError(line);
    }
    file.asks ||= decision === 'prompt';
    file.forbidden.push(...commands(fields.get('pattern'), line));
  }
  return file;
}

/** A pattern can list alternatives for each word. Beyond this number it is not a list of commands. */
const maxCommands = 256;

function commands(pattern: Value | undefined, line: number): string[][] {
  if (!Array.isArray(pattern) || pattern.length === 0) throw new RuleFileError(line);
  let found: string[][] = [[]];
  for (const word of pattern) {
    const choices: Value[] = typeof word === 'string' ? [word] : word;
    const texts = choices.filter((choice): choice is string => typeof choice === 'string');
    const complete = texts.length > 0 && texts.length === choices.length;
    if (!complete || found.length * texts.length > maxCommands) throw new RuleFileError(line);
    found = found.flatMap((start) => texts.map((text) => [...start, text]));
  }
  return found;
}

function tokens(text: string): Token[] {
  const pattern =
    /(?<space>\s+|#[^\n]*)|(?<name>[A-Za-z_]\w*)|(?<text>"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(?<sign>[()[\],=])/y;
  const found: Token[] = [];
  let line = 1;
  while (pattern.lastIndex < text.length) {
    const groups = pattern.exec(text)?.groups;
    if (groups === undefined) throw new RuleFileError(line);
    const { name, sign, space, text: quoted } = groups;
    if (name !== undefined) found.push({ kind: 'name', text: name, line });
    else if (sign !== undefined) found.push({ kind: 'sign', text: sign, line });
    else if (quoted !== undefined) found.push({ kind: 'text', text: unquoted(quoted, line), line });
    else line += space.split('\n').length - 1;
  }
  return found;
}

const escapes: ReadonlyMap<string, string> = new Map([
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['\\', '\\'],
  ['"', '"'],
  ["'", "'"],
]);

function unquoted(quoted: string, line: number): string {
  return quoted.slice(1, -1).replace(/\\(.)/g, (_, character: string) => {
    const value = escapes.get(character);
    if (value === undefined) throw new RuleFileError(line);
    return value;
  });
}

interface Call {
  name: string;
  line: number;
  fields: Map<string, Value>;
}

class Parser {
  readonly #tokens: readonly Token[];
  #at = 0;

  constructor(tokens: readonly Token[]) {
    this.#tokens = tokens;
  }

  /** The next call, or nothing at the end. */
  call(): Call | undefined {
    if (this.#at === this.#tokens.length) return undefined;
    const { kind, line, text: name } = this.#next();
    const names = kind === 'name' ? parameters.get(name) : undefined;
    if (names === undefined) throw new RuleFileError(line);
    this.#expect('(');
    const fields = new Map<string, Value>();
    while (!this.#skip(')')) {
      const start = this.#next();
      let field = names[fields.size];
      if (start.kind === 'name') {
        field = start.text;
        this.#expect('=');
      } else {
        this.#at--;
      }
      // A misspelled field would silently turn a ban into a permission.
      if (!names.includes(field) || fields.has(field)) throw new RuleFileError(start.line);
      fields.set(field, this.#value(0));
      if (!this.#skip(',')) {
        this.#expect(')');
        break;
      }
    }
    return { name, line, fields };
  }

  #value(depth: number): Value {
    const { kind, line, text } = this.#next();
    if (kind === 'text') return text;
    // No field nests deeper than a list of lists.
    if (kind !== 'sign' || text !== '[' || depth > 1) throw new RuleFileError(line);
    const items: Value[] = [];
    while (!this.#skip(']')) {
      items.push(this.#value(depth + 1));
      if (!this.#skip(',')) {
        this.#expect(']');
        break;
      }
    }
    return items;
  }

  #next(): Token {
    const token = this.#tokens.at(this.#at);
    if (token === undefined) throw new RuleFileError(this.#tokens.at(-1)?.line ?? 1);
    this.#at++;
    return token;
  }

  #skip(sign: string): boolean {
    const token = this.#tokens.at(this.#at);
    const found = token?.kind === 'sign' && token.text === sign;
    if (found) this.#at++;
    return found;
  }

  #expect(sign: string): void {
    const { kind, line, text } = this.#next();
    if (kind !== 'sign' || text !== sign) throw new RuleFileError(line);
  }
}
