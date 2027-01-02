import { namePattern } from '@sacty/contracts/config';
import type { Input, NewInput } from '@sacty/contracts/task';
import { TaskMode } from '@sacty/contracts/task';

import { safeSource } from '../job/paths.js';
import { oneOf } from '../job/shape.js';
import { validateCriteria } from '../policy/brief.js';
import { validateLenses } from '../policy/review.js';
import { integer, list, shape, text } from '../policy/shape.js';
import { short } from '../policy/text.js';
import { checkIssue, chosen, compact, confirmed, listed, plain, recipientTexts, shown } from './fields.js';
import { parseIssueUrl } from './issue-url.js';

import { isGrant } from '../services.js';
const isTexts = list(text);
const isNewInput = shape<NewInput>(
  { project: text },
  {
    services: list(isGrant),
    title: text,
    request: text,
    criteria: isTexts,
    mode: text,
    context: text,
    backend: text,
    environment: text,
    lenses: isTexts,
    from: isTexts,
    issue: integer,
    allowed_paths: isTexts,
    target: text,
    issue_url: text,
    preview: text,
    run: text,
    recipients: recipientTexts,
  },
);
const modes = Object.values(TaskMode);
const isMode = oneOf(...modes);

const editionPattern = /^[0-9a-f]{32}@[1-9][0-9]*$/;
const maxPaths = 64;

/** Applies to the text of a person and to the text of an issue. */
export function requestText(title: string, request: string): Pick<Input, 'title' | 'request'> {
  const result = { title: title.trim(), request: request.trim() };
  if (!short(result.title, 180) || !plain(result.request, 16_000)) {
    throw new Error('タイトルは1〜180文字の1行、本文は16,000文字以内にしてください');
  }
  return result;
}

/** Whether the settings permit the choices is a separate question. */
export function validateNewInput(value: unknown): NewInput {
  if (!isNewInput(value)) {
    throw new Error('依頼の項目と値の形式を確認してください。依頼者や実行するコマンドは指定できません');
  }
  const { project, title = '', request = '', issue = 0 } = value;
  if (!namePattern.test(project)) throw new Error('対象のプロジェクトを登録済みの名前で指定してください');
  checkIssue(issue);
  const issue_url = (value.issue_url ?? '').trim();
  if (issue_url !== '') parseIssueUrl(issue_url, 'syntax');
  if (issue > 0 && issue_url !== '') throw new Error('Issue は番号か URL の一方だけを指定してください');
  const imported = issue > 0 || issue_url !== '';
  if (imported && (title !== '' || request !== '')) {
    throw new Error('Issue と手入力の本文を同時に指定できません');
  }
  if (
    value.services &&
    (!value.services.length ||
      imported ||
      !request.trim() ||
      new Set(value.services.map((s) => s.name)).size !== value.services.length)
  )
    throw new Error('外部サービスは手入力した依頼で一度ずつ選択してください');
  const written = imported ? undefined : requestText(title, request);

  const criteria = listed(value.criteria)?.map((item) => item.trim());
  if (criteria !== undefined) validateCriteria(criteria);
  const lenses = listed(value.lenses);
  if (lenses !== undefined) validateLenses(lenses);

  return compact<NewInput>({
    project,
    services: value.services,
    title: written?.title,
    request: written?.request || undefined,
    issue: issue || undefined,
    issue_url: issue_url || undefined,
    target: registered(value.target, '作業対象'),
    preview: confirmed(value.preview),
    run: confirmed(value.run),
    recipients: shown(value.recipients),
    criteria,
    lenses,
    mode: chosen(value.mode, isMode, `進め方は ${modes.join('、')} から選んでください`),
    context: registered(value.context, '規約'),
    backend: registered(value.backend, '実行先'),
    environment: registered(value.environment, '作業環境'),
    from: editions(value.from),
    allowed_paths: paths(value.allowed_paths),
  });
}

function registered(name: string | undefined, label: string): string | undefined {
  if (name === undefined || name === '') return undefined;
  if (!namePattern.test(name)) throw new Error(`${label}を登録済みの名前で指定してください`);
  return name;
}

function editions(values: readonly string[] | undefined): string[] | undefined {
  const from = listed(values);
  if (from === undefined) return undefined;
  if (!from.every((ref) => editionPattern.test(ref))) {
    throw new Error('同じプロジェクトの保存済み成果を ID@版 で指定してください');
  }
  if (new Set(from).size !== from.length) throw new Error('同じ成果の版が複数回指定されています');
  return from;
}

function paths(values: readonly string[] | undefined): string[] | undefined {
  const allowed = listed(values);
  if (allowed === undefined) return undefined;
  if (allowed.length > maxPaths || new Set(allowed).size !== allowed.length || !allowed.every(safeSource)) {
    throw new Error(
      `変更可能なパスは、src や src/app.ts のような相対パスで重複なく${maxPaths}件以内にしてください。認証情報や設定のファイルは指定できません`,
    );
  }
  return allowed;
}
