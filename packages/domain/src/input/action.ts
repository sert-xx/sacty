import type { Brief } from '@sacty/contracts/policy';
import type { Action, TaskMode } from '@sacty/contracts/task';
import { ActionKind } from '@sacty/contracts/task';

import { oneOf } from '../job/shape.js';
import { isBrief, validateBrief } from '../policy/brief.js';
import type { Loose } from '../policy/shape.js';
import { flag, integer, list, shape, text } from '../policy/shape.js';
import { short } from '../policy/text.js';
import { checkRevision, chosen, compact, plain } from './fields.js';

const isAction = shape<Action>(
  { kind: text, revision: integer },
  {
    note: text,
    mode: text,
    brief: isBrief,
    revision_paths: list(text),
    criterion: text,
    replace: integer,
    implement_if_needed: flag,
    implement_now: flag,
  },
);
const kinds = Object.values(ActionKind);
const isKind = oneOf(...kinds);

/** A person can redirect a consultation to these. None of them starts a change without approval. */
const directions = ['ask', 'research', 'epic', 'research-epic', 'page', 'inspect', 'plan'] as const;
const isDirection = oneOf(...directions);

const needNote: ReadonlySet<ActionKind> = new Set<ActionKind>(['revise', 'replan', 'answer']);
const refuseNote: ReadonlySet<ActionKind> = new Set<ActionKind>(['amend', 'recheck']);

/**
 * Checks what the action states on its own. Whether the task accepts it now, and
 * whether an approval has to answer a question, depends on the task.
 */
export function validateAction(value: unknown): Action {
  if (!isAction(value)) {
    throw new Error('操作の項目と値の形式を確認してください。依頼者や実行するコマンドは指定できません');
  }
  const { kind, revision } = value;
  if (!isKind(kind)) throw new Error(`操作は ${kinds.join('、')} から選んでください`);
  checkRevision(revision);
  const note = (value.note ?? '').trim();
  if (!plain(note, 1200)) throw new Error('補足は1,200文字以内にしてください');
  if (needNote.has(kind) && note === '') throw new Error('判断の理由または回答を入力してください');
  if (refuseNote.has(kind) && note !== '') {
    throw new Error('この操作には補足を付けられません。補足を外してください');
  }
  return compact<Action>({
    kind,
    revision,
    note: note || undefined,
    mode: direction(kind, value.mode),
    brief: editedBrief(kind, value.brief),
    revision_paths: revisionPaths(kind, value.revision_paths),
    ...amendment(kind, value),
  });
}

function direction(kind: ActionKind, value: string | undefined): TaskMode | undefined {
  const problem = `訂正後の種類を ${directions.join('、')} から選んでください`;
  const mode = chosen(value, isDirection, problem);
  if (kind === 'redirect' && mode === undefined) throw new Error(problem);
  if (kind !== 'redirect' && mode !== undefined) {
    throw new Error('依頼の種類は、相談の訂正でだけ指定できます');
  }
  return mode;
}

function editedBrief(kind: ActionKind, brief: unknown): Brief | undefined {
  if (brief === undefined) return undefined;
  if (kind !== 'approve') throw new Error('編集した提案は、提案の承認でだけ指定できます');
  validateBrief(brief);
  return brief;
}

/** An empty selection could mean no file or every file, so it is refused. */
function revisionPaths(kind: ActionKind, names: readonly string[] | undefined): string[] | undefined {
  if (names === undefined) return undefined;
  if (kind !== 'revise') throw new Error('修正先のファイルは、修正の依頼でだけ指定できます');
  if (names.length === 0 || new Set(names).size !== names.length) {
    throw new Error('修正先は現在の差分から重複せず選択してください');
  }
  return [...names];
}

function amendment(kind: ActionKind, action: Loose<Action>): Partial<Action> {
  const { replace = 0, implement_if_needed: ifNeeded = false, implement_now: now = false } = action;
  const criterion = (action.criterion ?? '').trim();
  if (kind !== 'amend') {
    if (criterion !== '' || replace !== 0 || ifNeeded || now) {
      throw new Error('新しい条件とその実装の依頼は、条件の変更でだけ指定できます');
    }
    return {};
  }
  if (!short(criterion, 140) || replace < 0) {
    throw new Error('新しい条件を140文字以内の一文で指定してください。差し替える場合は条件の番号も必要です');
  }
  if (ifNeeded && now) {
    throw new Error('実装を依頼する時期は、必要な場合だけか、先に行うかの一方を選んでください');
  }
  return {
    criterion,
    replace: replace || undefined,
    implement_if_needed: ifNeeded || undefined,
    implement_now: now || undefined,
  };
}
