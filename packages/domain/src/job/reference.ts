import { checkCommands } from '../services.js';
import type { Skill } from '@sacty/contracts/config';
import type { Answer, Instructions, Manifest } from '@sacty/contracts/job';
import type { Citation, Deliverable } from '@sacty/contracts/policy';
import type { Files } from '@sacty/contracts/worktree';

import { lookup } from '../policy/shape.js';
import { validateDeliverable } from '../policy.js';
import { byteLength, fileData, inSources } from './files.js';

/**
 * A later answer can supersede an earlier one, but the keys of an object do not
 * carry their order. The keys only separate answers of the same revision.
 */
export function orderedAnswers(answers: Readonly<Record<string, Answer>> | undefined): Answer[] {
  return Object.entries(answers ?? {})
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, answer]) => answer)
    .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
}

export function hasWithheld(input: Instructions): boolean {
  return (input.references ?? []).some((reference) => reference.withheld === true);
}

/** Everything that people stated. Citations of "@request" count its lines. */
export function humanText(input: Instructions): string {
  const answers = orderedAnswers(input.answers).map(({ answer }) => answer);
  return [input.title, input.request, ...input.criteria, ...answers].join('\n');
}

/**
 * The colon cannot occur in the path of a source file. The key refers to the
 * material supplied to this stage, never to a file of the current branch.
 */
export function knowledgeSource(key: string): string {
  return `@knowledge:${key}`;
}

const guidePrefix = '@guide:';

/**
 * Names a file of the packed skills by its path in the pack. The project can
 * have a file at the same path, which is a different source.
 */
export function guideSource(path: string): string {
  return `${guidePrefix}${path}`;
}

/** The materials that are supplied with the request, by the name used in a citation. */
function inlineSources(
  input: Instructions,
  knowledge: Readonly<Record<string, Skill>> | undefined,
): Map<string, string> {
  const sources = new Map([['@request', humanText(input)]]);
  for (const service of input.services ?? [])
    for (const doc of service.documents)
      sources.set('@service/' + service.name + '/' + doc.id, doc.title + '\n' + doc.body);
  for (const [key, document] of Object.entries(knowledge ?? {})) {
    sources.set(knowledgeSource(key), document.text);
  }
  for (const [i, reference] of (input.references ?? []).entries()) {
    // A withheld text keeps its name, even if a file with the same name exists.
    sources.set(`@${i + 1}`, reference.withheld === true ? '' : reference.text);
  }
  return sources;
}

function fileText(files: Files | undefined, name: string): string | undefined {
  const file = files === undefined ? undefined : lookup(files, name);
  if (file === undefined) return undefined;
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fileData(file));
    return content.includes('\0') ? undefined : content;
  } catch {
    return undefined;
  }
}

function guideText(pack: Files | undefined, source: string): string | undefined {
  return source.startsWith(guidePrefix) ? fileText(pack, source.slice(guidePrefix.length)) : undefined;
}

/** Returns the line of the quote, or explains why no single line can be named. */
function quotedLine(body: string, { quote, line = 0 }: Citation, number: number): number {
  const at = body.indexOf(quote);
  if (at < 0) {
    throw new Error(
      `根拠${number}の引用が原文にありません。空白も含め一行の連続した文字列を抜き出してください`,
    );
  }
  const end = body.indexOf('\n', at);
  if (end < 0 || !body.includes(quote, end + 1)) return body.slice(0, at).split('\n').length;
  if (
    line < 1 ||
    !body
      .split('\n')
      .at(line - 1)
      ?.includes(quote)
  ) {
    throw new Error(
      `根拠${number}の引用が複数行に見つかります。行番号か、位置を特定できる長い引用を指定してください`,
    );
  }
  return line;
}

/**
 * Checks the answer and binds each quote to an actual line. It returns a copy
 * with these lines and does not change the answer itself. While `resolving`, a
 * wrong line is replaced. Otherwise it is an error.
 *
 * With a manifest, the content of the files is unknown. The runtime sends the
 * line, and only its range can be checked here.
 *
 * The pack always comes from the controller, so its quotes are compared with the
 * text on both sides. Pass exactly the pack that the material of this stage
 * names. Without it, no file of a skill can be cited.
 */
export function locate(
  input: Instructions,
  value: unknown,
  files: Files | undefined,
  manifest: Manifest | undefined,
  knowledge: Readonly<Record<string, Skill>> | undefined,
  resolving: boolean,
  pack?: Files,
): Deliverable {
  validateDeliverable(
    value,
    input.mode ?? '',
    input.criteria,
    input.notes_only === true && !input.target_pending,
  );
  if (value.actions?.length) {
    if (
      value.inspect ||
      value.use_inspection ||
      value.proposal ||
      value.epic ||
      value.unknowns.length ||
      value.assumptions.length ||
      !['ask', 'page'].includes(input.mode ?? '')
    )
      throw new Error('未確定の依頼や提案に更新操作を含めないでください');
    checkCommands(value.actions, input.services, input.request);
  }
  if (value.use_inspection !== undefined && !hasWithheld(input)) {
    throw new Error('非表示の点検資料がないため、追加の相談は不要です');
  }
  const inline = inlineSources(input, knowledge);
  const evidence = value.evidence.map((citation, i): Citation => {
    const { source, quote, line = 0 } = citation;
    let body = inline.get(source) ?? guideText(pack, source);
    if (body === undefined) {
      // The name of an unknown file of a skill is no path of the project either.
      if (!inSources(source, input.source_paths)) throw new Error('引用は選択済みの資料に限ります');
      if (manifest !== undefined) {
        const entry = lookup(manifest.entries, source);
        if (entry === undefined || line < 1 || line > entry.lines || byteLength(quote) > entry.bytes) {
          throw new Error('引用位置が基準版の範囲外です');
        }
        return citation;
      }
      body = fileText(files, source);
      if (body === undefined) {
        throw new Error(`根拠${i + 1}の出典が見つかりません。資料名か相対パスを確認してください`);
      }
    }
    const actual = quotedLine(body, citation, i + 1);
    if (!resolving && line !== actual) throw new Error('引用の行番号が原文と一致しません');
    return { ...citation, line: actual };
  });
  return { ...value, evidence };
}
