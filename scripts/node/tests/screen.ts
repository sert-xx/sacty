// 画面のソースから、利用者に見せる名称を日英の対で読み取る。構文として読むだけで、実行はしない。
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';
import { after } from 'node:test';
import { root } from '../bundle.js';

const api = new API();
after(() => api.close());

export type Language = 'ja' | 'en';

/** 画面の文。対訳にしていない文は、どちらの言語でも同じ。 */
export type Name = Readonly<Record<Language, string>>;

/** ソースに直接書いた文。埋め込む値は ${…} と書く。 */
function wordsOf(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLikeNode(node)) return node.text;
  if (ts.isJsxText(node)) return node.text.replace(/\s*\n\s*/g, ' ').trim();
  if (!ts.isTemplateExpression(node)) return undefined;
  return node.head.text + node.templateSpans.map(({ literal }) => '${…}' + literal.text).join('');
}

/** node の中の文を、書いた順に並べる。 */
function textsIn(node: ts.Node): string[] {
  const words = wordsOf(node);
  const texts = words ? [words] : [];
  node.forEachChild((child) => {
    texts.push(...textsIn(child));
  });
  return texts;
}

/** 全文と、件数や版を添えた文から取り出した名称。 */
const partsOf = (words: string): string[] => [words, ...words.split(/\s*(?:\$\{…\}|\u3000| · )\s*/)];

/** 同じ位置どうしを対にする。数が違えば、それぞれを相手の先頭に対応させる。 */
function align(ja: readonly string[], en: readonly string[]): Name[] {
  if (ja.length === en.length) return ja.map((words, i) => ({ ja: words, en: en[i] }));
  return [
    ...ja.map((words) => ({ ja: words, en: en[0] ?? '' })),
    ...en.map((words) => ({ ja: ja[0] ?? '', en: words })),
  ];
}

const takesPair = ({ parameters }: ts.SignatureDeclaration): boolean =>
  ['ja', 'en'].every((name, i) => {
    const parameter = parameters[i]?.name;
    return parameter !== undefined && ts.isIdentifier(parameter) && parameter.text === name;
  });

/** 日本語と英語を順に受け取る関数。say と text のほか、ja と en を引数に持つ関数。 */
function pairFunctions(source: ts.SourceFile): Set<string> {
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const { importClause, moduleSpecifier } = node;
      const bindings = importClause?.namedBindings;
      if (!ts.isStringLiteral(moduleSpecifier) || !/[/]locale$/.test(moduleSpecifier.text)) return;
      if (!bindings || !ts.isNamedImports(bindings)) return;
      for (const { name, propertyName } of bindings.elements) {
        if (['say', 'text'].includes((propertyName ?? name).text)) found.add(name.text);
      }
      return;
    }
    if (ts.isFunctionDeclaration(node) && node.name && takesPair(node)) found.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (ts.isArrowFunction(node.initializer) && takesPair(node.initializer)) found.add(node.name.text);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/** コメントと型は含まない。file は、構文の種類を拡張子で決めるために使う。 */
export function readNames(file: string, code: string): Name[] {
  using parsed = api.createSourceFile(file, code);
  const source = parsed.sourceFile;
  const pairs = pairFunctions(source);
  const names: Name[] = [];
  const add = (ja: readonly string[], en: readonly string[]): void => {
    for (const words of align(ja, en)) names.push(...align(partsOf(words.ja), partsOf(words.en)));
  };
  // paired は対訳の中。日本語の側の文を、英語の画面にもある文とは数えない。
  const visit = (node: ts.Node, paired: boolean): void => {
    if (ts.isTypeNode(node)) return;
    let inside = paired;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && pairs.has(node.expression.text)) {
      const [ja, en] = node.arguments;
      if (ja && en) {
        add(textsIn(ja), textsIn(en));
        inside = true;
      }
    }
    const words = inside ? undefined : wordsOf(node);
    if (words) add([words], [words]);
    node.forEachChild((child) => visit(child, inside));
  };
  visit(source, false);
  return names;
}

const names = globSync('apps/web/src/**/*.{ts,tsx}', { cwd: root }).flatMap((file) =>
  readNames(file, readFileSync(path.join(root, file), 'utf8')),
);

/** その言語の画面にない名称。文の一部に同じ語があるだけでは、あるとは数えない。 */
export const missing = (labels: readonly string[], language: Language): string[] =>
  labels.filter((label) => !names.some((name) => name[language] === label));

/** 英語の名称のうち、対になる日本語の名称を、日本語の資料が書いていないもの。 */
export const uncited = (labels: readonly string[], japanese: string): string[] =>
  labels.filter((label) => !names.some(({ ja, en }) => en === label && ja !== '' && japanese.includes(ja)));
