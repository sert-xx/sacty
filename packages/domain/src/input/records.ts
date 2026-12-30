import { namePattern } from '@sacty/contracts/config';
import type { ContextEdit, Feedback, KnowledgeRequest, LearnRequest, Lookup } from '@sacty/contracts/task';
import { FeedbackMode } from '@sacty/contracts/task';

import { byteLength } from '../job/limits.js';
import { safePath } from '../job/paths.js';
import { oneOf } from '../job/shape.js';
import { flag, integer, shape, text } from '../policy/shape.js';
import { short } from '../policy/text.js';
import { checkIssue, checkRecord, checkRevision, compact, plain } from './fields.js';

const isLookup = shape<Lookup>({}, { ref: text, query: text, offset: integer, diff: flag });
const isFeedback = shape<Feedback>({ revision: integer, ref: text, mode: text, reason: text }, {});
const isLearnRequest = shape<LearnRequest>({ revision: integer, ref: text }, { note: text });
const isKnowledgeRequest = shape<KnowledgeRequest>(
  { revision: integer, layer: text, name: text },
  { ref: text, when: text, rule: text, preview: text },
);
const isContextEdit = shape<ContextEdit>(
  { profile: text, layer: text, commit: text, file: text, text },
  { issue: integer, preview: text },
);
const feedbackModes = Object.values(FeedbackMode);
const isFeedbackMode = oneOf(...feedbackModes);

const commitPattern = /^[0-9a-f]{40}$/;
const previewPattern = /^[0-9a-f]{64}$/;
/** The limit of one document, in bytes. */
const maxDocument = 48 * 1024;

export function validateLookup(value: unknown): Lookup {
  if (!isLookup(value)) throw new Error('検索の項目と値の形式を確認してください');
  const { ref = '', offset = 0, diff = false } = value;
  const query = (value.query ?? '').trim();
  if (!plain(query, 300) || offset < 0) {
    throw new Error('検索語は300文字以内、読み飛ばす件数は0以上にしてください');
  }
  if (ref !== '') checkRecord(ref);
  if (ref !== '' && (query !== '' || offset !== 0)) {
    throw new Error('検索語か原典の番号の一方だけを指定してください');
  }
  if (diff && ref === '') throw new Error('当時の差分を見るには、原典の番号を指定してください');
  return compact<Lookup>({
    ref: ref || undefined,
    query: query || undefined,
    offset: offset || undefined,
    diff: diff || undefined,
  });
}

export function validateFeedback(value: unknown): Feedback {
  if (!isFeedback(value)) throw new Error('追記の項目と値の形式を確認してください');
  const { revision, ref, mode } = value;
  checkRevision(revision);
  checkRecord(ref);
  if (!isFeedbackMode(mode)) throw new Error(`追記の種類を ${feedbackModes.join('、')} から選んでください`);
  const reason = value.reason.trim();
  if (!short(reason, 480)) throw new Error('理由を480文字以内の1行で記入してください');
  return { revision, ref, mode, reason };
}

export function validateLearnRequest(value: unknown): LearnRequest {
  if (!isLearnRequest(value)) throw new Error('知識案の依頼の項目と値の形式を確認してください');
  const { revision, ref } = value;
  checkRevision(revision);
  checkRecord(ref);
  const note = (value.note ?? '').trim();
  if (note !== '' && !short(note, 480)) throw new Error('補足は480文字以内の1行にしてください');
  return compact<LearnRequest>({ revision, ref, note: note || undefined });
}

export function validateKnowledgeRequest(value: unknown): KnowledgeRequest {
  if (!isKnowledgeRequest(value)) throw new Error('提案の項目と値の形式を確認してください');
  const { revision, layer, name, ref = '' } = value;
  const when = (value.when ?? '').trim();
  const rule = (value.rule ?? '').trim();
  checkRevision(revision);
  if (!namePattern.test(layer) || !namePattern.test(name)) {
    throw new Error('提案先の層と、拡張子を除いた名前を63文字以内の英数字で指定してください');
  }
  // Together they state a decision of a person. A part of it is never taken for a lesson.
  const decision = ref !== '' || when !== '' || rule !== '';
  if (decision && (!short(ref, 128) || !short(when, 90) || !short(rule, 240))) {
    throw new Error('原典を選び、適用場面を90文字以内、決定を240文字以内で各1行にしてください');
  }
  return compact<KnowledgeRequest>({
    revision,
    layer,
    name,
    ref: ref || undefined,
    when: when || undefined,
    rule: rule || undefined,
    preview: confirmed(value.preview),
  });
}

/** The settings decide which files of a layer can be edited. The text is kept exactly. */
export function validateContextEdit(value: unknown): ContextEdit {
  if (!isContextEdit(value)) throw new Error('規約の変更の項目と値の形式を確認してください');
  const { profile, layer, commit, file, text: content, issue = 0 } = value;
  if (!namePattern.test(profile) || !namePattern.test(layer)) {
    throw new Error('規約と層を登録済みの名前で指定してください');
  }
  if (!commitPattern.test(commit)) throw new Error('原文と一緒に表示されたコミットを指定してください');
  if (!safePath(file)) throw new Error('変更するファイルを、層からの相対パスで指定してください');
  checkIssue(issue);
  const readable = content.isWellFormed() && !content.includes('\0') && content.trim() !== '';
  if (!readable || byteLength(content) > maxDocument) {
    throw new Error('変更後の原文は、48 KiB 以内の空でないテキストにしてください');
  }
  return compact<ContextEdit>({
    profile,
    layer,
    commit,
    file,
    text: content,
    issue: issue || undefined,
    preview: confirmed(value.preview),
  });
}

/** Without a preview nothing is written, so a damaged one must not count as absent. */
function confirmed(preview: string | undefined): string | undefined {
  if (preview === undefined || preview === '') return undefined;
  if (!previewPattern.test(preview)) throw new Error('確認値は、表示された値をそのまま指定してください');
  return preview;
}
