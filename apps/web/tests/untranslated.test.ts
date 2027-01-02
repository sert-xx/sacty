// 日本語と英語の対に入っていない文を、画面のソースから見つける。構文として読むだけで、実行も書き換えもしない。
// 訳さない文は、形で分かるものを sidesOf で見分け、分からないものだけを originals か compared に理由と一緒に書く。
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';

const api = new API();
after(() => api.close());

/**
 * 日本語のまま使う文と、その理由。「ファイル#関数や定数.項目」で、文のある場所だけを指す。
 * 画面に出す文を、訳さずに済ませるためには使わない。
 */
const originals: Readonly<Record<string, string>> = {
  'app/layout.tsx#metadata.description': '静的な HTML では言語を選べないので、1 つの説明に両方の言語で書く',
  'features/create/draft.ts#sample.title': 'デモの依頼の題名。依頼のデータとして送る',
  'features/create/draft.ts#sample.request': 'デモの依頼の本文。依頼のデータとして送る',
  'features/create/draft.ts#sample.criteria': 'デモの依頼の条件。依頼のデータとして送る',
  'features/create/draft.ts#titleFrom': '題名を作れない依頼に付ける題名。依頼のデータとして送る',
  'features/create/draft.ts#toInput.title': '作業環境だけを確かめる依頼の題名。依頼のデータとして送る',
  'features/detail/parts.tsx#useNavigation': '部品の組み立ての誤りを、開発者に伝える',
};

/**
 * サーバーが日本語で保存した記録と比べるために、同じ全文を組み立てる関数と、その理由。場所の書き方は originals と同じ。
 * 同じファイルの中で、=== の片側にだけ使える。画面に出すなど、ほかの使い方は onlyCompared で見つける。
 */
const compared: Readonly<Record<string, string>> = {
  'features/detail/model.ts#savedRequest': '修正の依頼の記録が、指示の控えと修正先から作る全文と同じかを見る',
};

/** 公開先のページに載る版の表記。ページでは訳さないので、英語の案内でも “ ” の中にそのまま示す。 */
const pageMark = /“資料版/g;

const letters = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
/** 和文の記号と、日本語に固定した日時の書式も含む。 */
const japanese =
  /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\u3000-\u303f\u30a0-\u30ff\uff00-\uffef]|^ja-JP$/u;

/** 文を照合したり区切ったりするメソッド。最初の引数は画面に出ない。 */
const matchers = new Set(['endsWith', 'includes', 'indexOf', 'replace', 'replaceAll', 'split', 'startsWith']);

/** 画面か読み上げに出る属性。label から後は、この画面の部品が使う名前。 */
const visible =
  /^(aria-(label|description|placeholder|roledescription|valuetext)|alt|title|placeholder|label|summary|hint|note)$/;

/** open は対の外、data は画面に出ない照合用の値。 */
type Side = 'open' | 'ja' | 'en' | 'data';

interface Facts {
  /** 日本語と英語を順に受け取る関数。say と text のほか、ja と en を引数に持つ関数。 */
  pairs: Set<string>;
  /** 呼んだ時の言語の文字列を返す、say と read。 */
  resolvers: Set<string>;
  /** 画面が英語かどうかを持つ変数。 */
  english: Set<string>;
  /** 対の日本語の側に、名前で渡した定数。 */
  halves: Set<string>;
}

interface Finding {
  file: string;
  line: number;
  column: number;
  kind: string;
  words: string;
}

function walk(node: ts.Node, act: (node: ts.Node) => void): void {
  act(node);
  node.forEachChild((child) => walk(child, act));
}

/** ソースに直接書いた文。埋め込む値は ${…} と書く。 */
function wordsOf(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLikeNode(node) || ts.isJsxText(node)) return node.text;
  if (!ts.isTemplateExpression(node)) return undefined;
  return node.head.text + node.templateSpans.map(({ literal }) => '${…}' + literal.text).join('');
}

/** `locale() === 'en'` か、それを持つ変数か、それにほかの条件を足したもの。 */
function asksEnglish(node: ts.Expression, english: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(node)) return english.has(node.text);
  if (!ts.isBinaryExpression(node)) return false;
  const { left, operatorToken, right } = node;
  if (operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return asksEnglish(left, english);
  const equal = operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken;
  return equal && left.getText() === 'locale()' && ts.isStringLiteral(right) && right.text === 'en';
}

const isTopLevel = (node: ts.VariableDeclaration): boolean => ts.isSourceFile(node.parent.parent.parent);

function factsOf(source: ts.SourceFile): Facts {
  const pairs = new Set<string>();
  const resolvers = new Set<string>();
  const english = new Set<string>();
  walk(source, (node) => {
    if (ts.isImportSpecifier(node)) {
      const declaration = node.parent.parent.parent;
      if (!ts.isImportDeclaration(declaration)) return;
      const from = declaration.moduleSpecifier.getText();
      if (!/[/]locale['"]$/.test(from)) return;
      const imported = (node.propertyName ?? node.name).text;
      if (imported === 'say' || imported === 'text') pairs.add(node.name.text);
      if (imported === 'say' || imported === 'read') resolvers.add(node.name.text);
    } else if (ts.isFunctionLike(node)) {
      const [first, second] = node.parameters.map((param) =>
        ts.isParameterDeclaration(param) ? param.name.getText() : undefined,
      );
      const owner = ts.isVariableDeclaration(node.parent)
        ? node.parent.name
        : 'name' in node
          ? node.name
          : undefined;
      if (owner && first === 'ja' && second === 'en') pairs.add(owner.getText());
    } else if (ts.isVariableDeclaration(node) && node.initializer && asksEnglish(node.initializer, english)) {
      english.add(node.name.getText());
    }
  });

  const passed = new Set<string>();
  const constants: string[] = [];
  walk(source, (node) => {
    if (ts.isCallExpression(node) && pairs.has(node.expression.getText())) {
      const [ja] = node.arguments;
      if (ja && ts.isIdentifier(ja)) passed.add(ja.text);
    } else if (ts.isVariableDeclaration(node) && node.initializer && isTopLevel(node)) {
      if (japanese.test(wordsOf(node.initializer) ?? '')) constants.push(node.name.getText());
    }
  });
  return { pairs, resolvers, english, halves: new Set(constants.filter((name) => passed.has(name))) };
}

const returns = (node: ts.Statement): boolean =>
  ts.isReturnStatement(node) || (ts.isBlock(node) && node.statements.some(ts.isReturnStatement));

/** 対訳や照合の形から分かる、子の置き場所。ここにない子は、親と同じ場所にある。 */
function sidesOf(node: ts.Node, { english, halves, pairs }: Facts): Map<ts.Node, Side> {
  const sides = new Map<ts.Node, Side>();
  const pair = (ja: ts.Node | undefined, en: ts.Node | undefined) => {
    if (ja) sides.set(ja, 'ja');
    if (en) sides.set(en, 'en');
  };
  if (ts.isCallExpression(node)) {
    const { arguments: args, expression: callee } = node;
    if (ts.isIdentifier(callee) && pairs.has(callee.text)) pair(args[0], args[1]);
    const matching = ts.isPropertyAccessExpression(callee) && matchers.has(callee.name.text);
    if (matching && args[0]) sides.set(args[0], 'data');
  } else if (ts.isObjectLiteralExpression(node)) {
    const [ja, en] = ['ja', 'en'].map((key) =>
      node.properties.find((prop) => 'name' in prop && prop.name?.getText() === key),
    );
    if (ja && en) pair(ja, en);
  } else if (ts.isVariableDeclaration(node)) {
    if (node.initializer && isTopLevel(node) && halves.has(node.name.getText()))
      pair(node.initializer, undefined);
  } else if (ts.isConditionalExpression(node)) {
    if (asksEnglish(node.condition, english)) pair(node.whenFalse, node.whenTrue);
  } else if (ts.isIfStatement(node)) {
    if (asksEnglish(node.expression, english)) pair(node.elseStatement, node.thenStatement);
  } else if (ts.isBlock(node)) {
    // 英語で先に返せば、残りは日本語のときだけ動く。
    const early = node.statements.findIndex(
      (item) => ts.isIfStatement(item) && asksEnglish(item.expression, english) && returns(item.thenStatement),
    );
    if (early >= 0) for (const rest of node.statements.slice(early + 1)) pair(rest, undefined);
  } else if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'noscript') {
    // JavaScript が動かなければ言語を選べないので、両方の言語を並べる。
    const written = node.children.filter(ts.isJsxElement);
    const [en] = written.filter(({ openingElement }) =>
      openingElement.attributes.properties.some((item) => item.getText() === 'lang="en"'),
    );
    if (en) for (const item of written) sides.set(item, item === en ? 'en' : 'ja');
  }
  return sides;
}

/** 日本語の文があるのに、英語が空の対。 */
function lacksEnglish(sides: ReadonlyMap<ts.Node, Side>): boolean {
  const entries = [...sides];
  const blank = ([node, side]: [ts.Node, Side]) =>
    side === 'en' && wordsOf(ts.isPropertyAssignment(node) ? node.initializer : node)?.trim() === '';
  return entries.some(blank) && entries.some(([node, side]) => side === 'ja' && letters.test(node.getText()));
}

const joining = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/** そのまま画面か読み上げに出る位置か。条件や関数の引数と、コードやキーの表記は含まない。 */
function isShown(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isJsxAttribute(parent)) return visible.test(parent.name.getText());
  if (ts.isJsxElement(parent)) return !/^(code|kbd|pre)$/.test(parent.openingElement.tagName.getText());
  if (ts.isJsxFragment(parent)) return true;
  if (ts.isConditionalExpression(parent)) return parent.condition !== node && isShown(parent);
  if (ts.isBinaryExpression(parent)) return joining.has(parent.operatorToken.kind) && isShown(parent);
  return (ts.isJsxExpression(parent) || ts.isParenthesizedExpression(parent)) && isShown(parent);
}

/** 製品名、略語、単位、パスや識別子のほかに、英語の語があるか。 */
const hasEnglish = (words: string): boolean =>
  words
    .replace(/\b(Sacty|GitHub|Git|Issue)\b/g, '')
    .split(/\s+/)
    .some((word) => /^\W*(?=[A-Za-z]*[a-z])[A-Za-z]{3,}\W*$/.test(word));

/** 直す人が、画面のどこに出る文かを見分けるための名前。 */
function kindOf(node: ts.Node): string {
  const holder = ts.findAncestor(node.parent, (item) =>
    ts.isJsxAttribute(item) ? true : (ts.isJsxElement(item) || ts.isFunctionLike(item)) && 'quit',
  );
  if (holder && ts.isJsxAttribute(holder)) return `${holder.name.getText()} の文`;
  if (ts.isJsxText(node)) return '画面の文';
  return ts.isTemplateExpression(node) ? '動的な文' : '文';
}

function declaredName(node: ts.Node): string | undefined {
  const named =
    ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isPropertyAssignment(node);
  return named ? node.name?.getText() : undefined;
}

/** 照合用の関数の名前を、公開しない宣言か、=== の片側にだけ書いているか。比較の結果は真偽なので、文は画面に出ない。 */
function onlyCompared(name: ts.Identifier): boolean {
  const { parent } = name;
  if ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) && parent.name === name)
    return (ts.getCombinedModifierFlags(parent) & ts.ModifierFlags.Export) === 0;
  const value = ts.isCallExpression(parent) && parent.expression === name ? parent : name;
  const outer = value.parent;
  return ts.isBinaryExpression(outer) && outer.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken;
}

/** used は、originals と records のうち、このファイルで実際に使ったもの。 */
function inspect(
  file: string,
  code: string,
  records: Readonly<Record<string, string>> = compared,
): { findings: Finding[]; used: Set<string> } {
  using parsed = api.createSourceFile(file, code);
  const source = parsed.sourceFile;
  const facts = factsOf(source);
  const findings: Finding[] = [];
  const used = new Set<string>();
  const places = Object.keys(records).filter((place) => place.startsWith(`${file}#`));
  const recordNames = new Set(places.map((place) => place.split(/[#.]/).at(-1)));

  const report = (node: ts.Node, kind: string, text: string) => {
    const { character, line } = source.getLineAndCharacterOfPosition(node.getStart());
    const words = text.replace(/\s+/g, ' ').trim() || '（全角の空白）';
    findings.push({ file, line: line + 1, column: character + 1, kind, words });
  };

  const judge = (node: ts.Node, words: string, side: 'open' | 'en', trail: string) => {
    if (japanese.test(words.replace(pageMark, ''))) {
      const place = `${file}#${trail}`;
      if (Object.hasOwn(originals, place) || Object.hasOwn(records, place)) used.add(place);
      else report(node, side === 'en' ? '英語の側の日本語' : kindOf(node), words);
    } else if (side === 'open' && isShown(node) && hasEnglish(words)) {
      report(node, '英語だけの文', words);
    }
  };

  const visit = (node: ts.Node, side: Side, trail: string, deferred: boolean): void => {
    if (ts.isTypeNode(node)) return;
    const here = [trail, declaredName(node)].filter(Boolean).join('.');
    const sides = sidesOf(node, facts);
    if (lacksEnglish(sides)) report(node, '英語が空の対', node.getText());
    if (ts.isIdentifier(node) && recordNames.has(node.text) && !onlyCompared(node))
      report(node, '比較のほかに使う照合用の文', node.text);
    if (side === 'open' || side === 'en') {
      const words = wordsOf(node);
      if (words !== undefined) judge(node, words, side, here);
      const declared = ts.isVariableDeclaration(node.parent) && node.parent.name === node;
      if (ts.isIdentifier(node) && facts.halves.has(node.text) && !declared)
        report(node, '対の日本語だけを使う文', node.text);
    }
    if (!deferred && ts.isCallExpression(node) && facts.resolvers.has(node.expression.getText()))
      report(node, '切り替わらない文（モジュール直下）', node.getText());
    const inside = deferred || ts.isFunctionLike(node);
    node.forEachChild((child) => visit(child, sides.get(child) ?? side, here, inside));
  };
  source.forEachChild((node) => visit(node, 'open', '', false));
  return { findings, used };
}

/** ファイルごとの件数と、場所つきの一覧。 */
function describe(findings: readonly Finding[]): string {
  const counts = new Map<string, number>();
  for (const { file } of findings) counts.set(file, (counts.get(file) ?? 0) + 1);
  const shorten = (words: string) => (words.length > 80 ? `${words.slice(0, 80)}…` : words);
  return [
    `対訳を確かめる文が ${findings.length} 件あります。画面の文は say か text で日英の対にしてください。`,
    'サーバーの文との照合は、正規表現か照合用のメソッドで書けば数えません。',
    '記録と比べる全文を組み立てるなら、比較だけに使う関数に分けて compared に指定してください。',
    '',
    ...[...counts].map(([file, count]) => `${String(count).padStart(5)} 件  src/${file}`),
    '',
    ...findings.map(
      ({ column, file, kind, line, words }) => `src/${file}:${line}:${column} [${kind}] ${shorten(words)}`,
    ),
  ].join('\n');
}

const checkWith = (records: Readonly<Record<string, string>>, ...lines: string[]): string[] =>
  inspect(
    'sample.tsx',
    ["import { locale, read, say, text } from '@/lib/locale';", ...lines].join('\n'),
    records,
  ).findings.map(({ kind, words }) => `${kind}: ${words}`);

const check = (...lines: string[]): string[] => checkWith({}, ...lines);

const root = fileURLToPath(new URL('../src/', import.meta.url));
const files = (await readdir(root, { recursive: true })).filter((name) => /\.tsx?$/.test(name)).sort();
const reports = await Promise.all(
  files.map(async (name) => inspect(name, await readFile(path.join(root, name), 'utf8'))),
);

test('対の外の日本語を、固定の表、動的な文、画面、読み上げのどこでも見つける', () => {
  assert.deepEqual(
    check(
      'const states = { queued: "待機中" };',
      'const count = (n: number) => `${n} 件`;',
      'const joined = (names: string[]) => names.join("、");',
      'const day = (time: Date) => time.toLocaleDateString("ja-JP");',
      'const view = () => <p title="題">本文{open ? "開く" : null}<i aria-label={`${name} を消す`} /></p>;',
    ),
    [
      '文: 待機中',
      '動的な文: ${…} 件',
      '文: 、',
      '文: ja-JP',
      'title の文: 題',
      '画面の文: 本文',
      '文: 開く',
      'aria-label の文: ${…} を消す',
    ],
  );
});

test('日英の対と、対になる形は数えない', () => {
  assert.deepEqual(
    check(
      'const queued = text("待機中", "Queued");',
      'const count = (n: number) => say(`${n} 件${n > 9 ? "以上" : ""}`, `${n} tasks`);',
      'const approve = () => say(<>{version} を承認</>, <>Approve {version}</>);',
      'const names = { ja: "日本語", en: "English" };',
      'const noted = (ja: string, en: string) => say(`（${ja}）`, ` (${en})`);',
      'const updated = () => noted("更新", "updated");',
      'const closed = "閉じました";',
      'const closedText = text(closed, "Closed");',
      'function end(message: string) {',
      '  const english = locale() === "en" && message !== "";',
      '  return english ? "." : "。";',
      '}',
      'function day(time: Date) {',
      '  if (locale() === "en") return time.toLocaleDateString("en-US");',
      '  return time.toLocaleDateString("ja-JP");',
      '}',
      'const page = () => <noscript><p>有効にしてください</p><p lang="en">Enable it</p></noscript>;',
      'const edition = () => say("資料版 1", "Shown as “資料版 1”");',
    ),
    [],
  );
});

test('利用者とサーバーの値、文の照合、コメントと型は数えない', () => {
  assert.deepEqual(
    check(
      '// 依頼の原文は変えない。',
      'type Mark = "済";',
      'const view = () => <p title={task.title}>{task.request}{/* 原文 */}</p>;',
      'const outdated = (message: string) => /更新されました/.test(message) || message.includes("更新");',
      'const head = (message: string) => message.split("。")[0].replace("。", "");',
    ),
    [],
  );
  // 置き換えた後の文は画面に出る。
  assert.deepEqual(check('const shown = (name: string) => name.replace("a", "担当");'), ['文: 担当']);
});

test('照合用に指定した文は、同じファイルの中で、全文の比較にだけ使える', () => {
  const records = { 'sample.tsx#saved': '保存した依頼と比べる' };
  const saved = 'const saved = (words: string) => `依頼しました。${words}`;';
  const misused = '比較のほかに使う照合用の文: saved';

  assert.deepEqual(checkWith(records, saved, 'const own = detail === saved(answer) ? answer : detail;'), []);
  assert.deepEqual(
    checkWith(
      records,
      saved,
      'const view = () => <p title={saved(answer)}>{saved(answer)}</p>;',
      'const shown = () => say(saved(answer), "Requested");',
      'const partial = detail.startsWith(saved(""));',
      'const build = saved;',
    ),
    Array(5).fill(misused),
  );
  assert.deepEqual(checkWith(records, `export ${saved}`), [misused]);

  // 指定のない文は、比較に使っても、照合用の関数の隣にあっても数える。
  assert.deepEqual(
    checkWith(records, saved, 'const waiting = label === "待機中";', 'const sent = () => "依頼しました";'),
    ['文: 待機中', '文: 依頼しました'],
  );
});

test('対にしても、英語で読めないか切り替わらない文を見つける', () => {
  assert.deepEqual(
    check(
      'const left = () => say("確認", "確認する");',
      'const empty = text("確認", "");',
      'const fixed = say("確認", "Check");',
      'const closed = "閉じました";',
      'const closedText = text(closed, "Closed");',
      'const shown = () => closed;',
      'const page = () => <noscript><p>有効にしてください</p></noscript>;',
    ),
    [
      '英語の側の日本語: 確認する',
      '英語が空の対: text("確認", "")',
      '切り替わらない文（モジュール直下）: say("確認", "Check")',
      '対の日本語だけを使う文: closed',
      '画面の文: 有効にしてください',
    ],
  );
});

test('画面と読み上げに出る英語だけの文を見つけ、名前や識別子とは区別する', () => {
  assert.deepEqual(
    check(
      'const view = () => <button aria-label="Close dialog">{busy ? "Saving" : "PR"} now</button>;',
      'const plain = () => <p id="main" className="flex gap-2" title={`Issue #${n}`}>Sacty {n} ms</p>;',
      'const input = () => <Input placeholder="knowledge/glossary.md" kind={kind === "open" ? "a" : "b"} />;',
      'const code = () => <code>main</code>;',
    ),
    ['英語だけの文: Close dialog', '英語だけの文: Saving', '英語だけの文: now'],
  );
});

test('訳さない文の指定は、今のソースで使うものだけにする', () => {
  const used = new Set(reports.flatMap((report) => [...report.used]));
  const unused = Object.keys({ ...originals, ...compared }).filter((place) => !used.has(place));
  assert.deepEqual(unused, [], '文を移したか消したなら、originals か compared の指定も直してください');
});

test('画面のソースに、日英の対がない文を残さない', () => {
  assert.ok(files.includes(path.join('app', 'layout.tsx')), '画面のソースを読めていません');
  const findings = reports.flatMap((report) => report.findings);
  if (findings.length) assert.fail(describe(findings));
});
