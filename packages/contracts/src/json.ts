/** Containers open at once. This also bounds recursion and stops on a cycle. */
const maxDepth = 48;
const loneSurrogate = /\p{Surrogate}/u;

/**
 * Parses one unambiguous JSON document. Field names are compared exactly, after
 * decoding escapes, because names that differ only by case are different files.
 */
export function parseJson(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The original message quotes the input, which may hold a secret.
    throw new Error('JSONの形式が不正です');
  }
  checkTokens(text);
  return value;
}

/**
 * Encodes plain data with sorted field names and no spaces, so that equal data
 * always gives equal text. A field set to undefined counts as absent. Any other
 * value that parseJson could not give back is rejected instead of altered.
 */
export function canonicalJson(value: unknown): string {
  const out: string[] = [];
  write(out, value, 0);
  return out.join('');
}

/** Finds what JSON.parse lets through. The text must already be valid JSON. */
function checkTokens(text: string): void {
  // The names seen in each open container. Arrays have none.
  const open: (Set<string> | undefined)[] = [];
  let latest = '';
  for (let at = 0; at < text.length; at++) {
    const char = text.charAt(at);
    switch (char) {
      case '"': {
        const end = closingQuote(text, at);
        latest = decodeString(text.slice(at, end + 1));
        checkText(latest);
        at = end;
        break;
      }
      case ':': {
        // Outside a string, a colon always follows a field name.
        const names = open.at(-1);
        if (names?.has(latest)) throw new Error('JSONに重複した項目があります');
        names?.add(latest);
        break;
      }
      case '{':
      case '[':
        checkDepth(open.length);
        open.push(char === '{' ? new Set() : undefined);
        break;
      case '}':
      case ']':
        open.pop();
        break;
      default:
        if ('-0123456789'.includes(char)) {
          const end = numberEnd(text, at);
          checkNumber(Number(text.slice(at, end)));
          at = end - 1;
        }
    }
  }
}

function closingQuote(text: string, start: number): number {
  let end = start;
  for (;;) {
    end = text.indexOf('"', end + 1);
    // Each run of backslashes ends at one quote, so none is counted twice.
    let slashes = 0;
    while (text.charAt(end - 1 - slashes) === '\\') slashes++;
    if (slashes % 2 === 0) return end;
  }
}

function decodeString(token: string): string {
  return token.includes('\\') ? (JSON.parse(token) as string) : token.slice(1, -1);
}

function numberEnd(text: string, start: number): number {
  let end = start + 1;
  while (end < text.length && '+-.0123456789Ee'.includes(text.charAt(end))) end++;
  return end;
}

function write(out: string[], value: unknown, depth: number): void {
  if (value === null || typeof value === 'boolean') {
    out.push(String(value));
    return;
  }
  if (typeof value === 'string') {
    checkText(value);
    out.push(JSON.stringify(value));
    return;
  }
  if (typeof value === 'number') {
    checkNumber(value);
    out.push(JSON.stringify(value));
    return;
  }
  if (typeof value !== 'object') throw new Error('JSONで表せない値があります');
  checkDepth(depth);
  if (Array.isArray(value)) writeArray(out, value, depth);
  else writeObject(out, value, depth);
}

function writeArray(out: string[], items: readonly unknown[], depth: number): void {
  out.push('[');
  // A hole reads as undefined, which write rejects.
  for (let i = 0; i < items.length; i++) {
    if (i > 0) out.push(',');
    write(out, items[i], depth + 1);
  }
  out.push(']');
}

function writeObject(out: string[], value: object, depth: number): void {
  // Dates, maps and byte arrays would otherwise lose their content silently.
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    throw new Error('JSONで表せない値があります');
  }
  const fields: [string, unknown][] = Object.entries(value);
  // By code unit, so that the order does not depend on the locale.
  fields.sort(([a], [b]) => (a < b ? -1 : 1));
  let separator = '';
  out.push('{');
  for (const [name, field] of fields) {
    if (field === undefined) continue;
    checkText(name);
    out.push(separator, JSON.stringify(name), ':');
    write(out, field, depth + 1);
    separator = ',';
  }
  out.push('}');
}

function checkDepth(depth: number): void {
  if (depth >= maxDepth) throw new Error('JSONの入れ子が深すぎます');
}

/** Different unpaired surrogates would become the same bytes in UTF-8. */
function checkText(text: string): void {
  if (loneSurrogate.test(text)) throw new Error('JSONに不正な文字があります');
}

/** Beyond this range, different integers are read as the same number. */
function checkNumber(value: number): void {
  if (!(Math.abs(value) <= Number.MAX_SAFE_INTEGER)) {
    throw new Error('JSONに扱えない数値があります');
  }
}
