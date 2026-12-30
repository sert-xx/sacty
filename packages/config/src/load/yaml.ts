import { isAlias, isMap, isScalar, isSeq, parseAllDocuments } from 'yaml';
import type { YAMLMap } from 'yaml';

/** Keeps the written text, because an argument such as 1.0 must not become 1. */
export interface ScalarNode {
  readonly kind: 'scalar';
  readonly value: string | number | boolean | null;
  readonly text: string;
}
export interface ListNode {
  readonly kind: 'list';
  readonly items: readonly Node[];
}
export interface MapNode {
  readonly kind: 'map';
  readonly fields: ReadonlyMap<string, Node>;
}
export type Node = ScalarNode | ListNode | MapNode;

// Far deeper than any setting. It keeps the recursion below the stack limit.
const maxDepth = 32;

/**
 * Parses exactly one document. An error gives the line but never the content,
 * which can hold a secret that was pasted by mistake.
 */
export function parseYaml(text: string): Node {
  const documents = parse(text);
  for (const { errors, warnings } of documents) {
    const [problem] = [...errors, ...warnings];
    if (problem !== undefined) throw syntaxError(problem.linePos?.[0].line);
  }
  const [document] = documents;
  if (document === undefined) throw new Error('設定ファイルに内容がありません');
  if (documents.length > 1) throw new Error('YAML 文書は1つだけ指定してください');
  return new Converter().convert(document.contents, 0);
}

function parse(text: string) {
  try {
    return parseAllDocuments(text, { schema: 'core', resolveKnownTags: false });
  } catch {
    // Extreme nesting exhausts the stack of the parser.
    throw syntaxError();
  }
}

function syntaxError(line?: number): Error {
  const place = line === undefined ? '' : `（${line} 行目）`;
  return new Error(`YAML の構文、重複した項目、タグを確認してください${place}`);
}

class Converter {
  // Aliases share the converted node, so that repeated ones cost nothing. A node
  // is only registered when it is complete, which excludes a cycle.
  readonly #anchors = new Map<string, Node>();

  convert(node: unknown, depth: number): Node {
    if (depth > maxDepth) throw new Error('YAML の入れ子が深すぎます');
    if (isAlias(node)) {
      const target = this.#anchors.get(node.source);
      if (target === undefined) throw new Error('YAML の参照先が見つかりません');
      return target;
    }
    const result = this.#content(node, depth);
    if ((isScalar(node) || isMap(node) || isSeq(node)) && node.anchor !== undefined) {
      this.#anchors.set(node.anchor, result);
    }
    return result;
  }

  #content(node: unknown, depth: number): Node {
    if (node === null || node === undefined) return { kind: 'scalar', value: null, text: '' };
    if (isMap(node)) return this.#map(node, depth);
    if (isSeq(node)) {
      return { kind: 'list', items: node.items.map((item) => this.convert(item, depth + 1)) };
    }
    if (!isScalar(node)) throw syntaxError();
    const { value } = node;
    if (typeof value === 'string') return { kind: 'scalar', value, text: wellFormed(value) };
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      return { kind: 'scalar', value, text: node.source ?? String(value ?? '') };
    }
    throw syntaxError();
  }

  #map(map: YAMLMap, depth: number): MapNode {
    const fields = new Map<string, Node>();
    const merged: Node[] = [];
    for (const { key, value } of map.items) {
      const name = this.convert(key, depth + 1);
      const child = this.convert(value, depth + 1);
      if (name.kind !== 'scalar' || name.value === null) throw new Error('YAML の項目名を確認してください');
      if (name.text === '<<' && isScalar(key) && key.type === 'PLAIN') {
        merged.push(...(child.kind === 'list' ? child.items : [child]));
      } else if (fields.has(name.text)) {
        throw syntaxError();
      } else {
        fields.set(name.text, child);
      }
    }
    // A field written in the map itself wins, then the first merged map.
    for (const source of merged) {
      if (source.kind !== 'map') throw new Error('YAML の << には項目の集まりを指定してください');
      for (const [name, child] of source.fields) if (!fields.has(name)) fields.set(name, child);
    }
    return { kind: 'map', fields };
  }
}

/** Text with an unpaired surrogate has no UTF-8 form and could not be stored. */
function wellFormed(text: string): string {
  if (!text.isWellFormed()) throw new Error('YAML に不正な文字があります');
  return text;
}
