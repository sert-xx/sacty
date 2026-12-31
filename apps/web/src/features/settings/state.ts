import { read, text, type Text } from '@/lib/locale';
import type {
  DefinitionFile,
  DefinitionTexts,
  ProjectChange,
  ProjectEdit,
  ProjectSettings,
  SettingsProposal,
} from '@/lib/types';
import { definitionFiles, fileNames, joinedText, keepLineEnds, originalText } from './model';

/** 原文の編集か、以前の版に戻すか。1 回の提案ではどちらか一方だけを送る。 */
export type Mode = 'files' | 'restore';

// 管理トークンはこの状態に入れない。
export interface SettingsState {
  step: 'open' | 'edit' | 'confirm' | 'done';
  project: string;
  settings: ProjectSettings | null;
  mode: Mode;
  texts: Record<DefinitionFile, string>;
  restore: string;
  reason: string;
  /** 差分を確認した入力そのもの。提案と照合では、これだけを送る。 */
  pending: ProjectEdit | null;
  change: ProjectChange | null;
  /** 結果を確認できていない送信。PR ができている場合がある。 */
  sent: { preview: string; digest: string } | null;
  /** 最新の設定を読み直すまで、差分の確認へ進めない。 */
  stale: boolean;
  /** 登録先の Git が替わった。前の Git の入力を、新しい Git への提案にしない。 */
  moved: boolean;
  /** 画面の案内。言語を替えても読めるよう、対訳のまま持つ。 */
  notice: Text | '';
  /** 自分とほかの人の両方が変えたファイル。最新の原文と見比べてもらう。 */
  conflicts: DefinitionFile[];
  proposal: SettingsProposal | null;
}

export type SettingsAction =
  | { type: 'opened'; project: string; settings: ProjectSettings }
  | { type: 'choose' }
  | { type: 'mode'; mode: Mode }
  | { type: 'text'; file: DefinitionFile; text: string }
  | { type: 'restore'; commit: string }
  | { type: 'reason'; reason: string }
  | { type: 'revert' }
  | { type: 'checked'; edit: ProjectEdit; change: ProjectChange }
  | { type: 'back' }
  | { type: 'conflict' }
  | { type: 'uncertain' }
  | { type: 'reread'; settings: ProjectSettings }
  | { type: 'proposed'; proposal: SettingsProposal };

const settled = {
  pending: null,
  change: null,
  sent: null,
  stale: false,
  moved: false,
  notice: '' as const,
  conflicts: [],
  proposal: null,
};
const untouched = { mode: 'files', texts: { project: '', repositories: '' }, restore: '', reason: '' } as const;

export const initialSettings: SettingsState = {
  step: 'open',
  project: '',
  settings: null,
  ...untouched,
  ...settled,
};

export function changedFiles({ settings, texts }: SettingsState): DefinitionFile[] {
  return definitionFiles.filter((file) => texts[file] !== originalText(settings, file));
}

/** 閉じると失う入力があるか。選んでいない方の変更方法に残した入力も数える。 */
export function isDirty(state: SettingsState): boolean {
  if (state.step !== 'edit' && state.step !== 'confirm') return false;
  return changedFiles(state).length > 0 || state.restore !== '' || state.reason.trim() !== '';
}

/**
 * 詳しい検証はサーバーが行う。ここでは送る前に分かる誤りだけを返す。
 * 案内を出したまま言語を替えても読めるよう、対訳のまま返す。
 */
export function draftFault(state: SettingsState): Text | '' {
  const { mode, reason, restore, texts } = state;
  const changed = changedFiles(state);
  if (mode === 'restore' && !restore) return text('戻す版を選んでください。', 'Select the version to restore.');
  if (mode === 'files' && !changed.length)
    return text('原文に変更がありません。', 'The files have no changes.');
  const blank = mode === 'files' ? changed.find((file) => !texts[file].trim()) : undefined;
  if (blank)
    return text(
      `${fileNames[blank]} は空にできません。ファイルをなくすには、そのファイルがなかった版に戻すか、Git で直接削除してください。`,
      `${fileNames[blank]} cannot be empty. To remove the file, restore a version that did not have it, or delete it directly in Git.`,
    );
  if (!reason.trim()) return text('変更の理由を入力してください。', 'Enter a reason for the change.');
  if (reason.trim().length > 240)
    return text(
      '変更の理由は 240 文字以内にしてください。',
      'Keep the reason for the change within 240 characters.',
    );
  return '';
}

export const draftProblem = (state: SettingsState): string => read(draftFault(state));

/** 変えたファイルだけを送る。送り先と操作した人は、サーバーが登録と認証から決める。 */
export function editOf(state: SettingsState): ProjectEdit | null {
  const { mode, restore, settings, texts } = state;
  if (!settings) return null;
  const base = settings.digest;
  const reason = state.reason.trim();
  if (mode === 'restore') return { base, restore, reason };
  const files: DefinitionTexts = {};
  for (const file of changedFiles(state)) files[file] = texts[file];
  return { base, files, reason };
}

export function reduceSettings(state: SettingsState, action: SettingsAction): SettingsState {
  switch (action.type) {
    case 'opened':
      return opened(action.project, action.settings);
    case 'choose':
      return initialSettings;
    case 'mode':
      return { ...state, mode: action.mode };
    case 'text': {
      const text = keepLineEnds(originalText(state.settings, action.file), action.text);
      return { ...state, texts: { ...state.texts, [action.file]: text } };
    }
    case 'restore':
      return { ...state, restore: action.commit };
    case 'reason':
      return { ...state, reason: action.reason };
    case 'revert':
      return state.settings ? opened(state.project, state.settings) : state;
    case 'checked':
      return checked(state, action.edit, action.change);
    case 'back': {
      const next: SettingsState = { ...state, step: 'edit', pending: null, change: null };
      if (!state.sent) return next;
      return {
        ...next,
        stale: true,
        notice: text(
          '前に送った提案の結果は、まだ確認できていません。最新の設定を読み直すと、PR ができているかを確かめられます。',
          'The result of the proposal you sent earlier is still unconfirmed. Reload the latest settings to check whether a PR was created.',
        ),
      };
    }
    case 'conflict': {
      if (state.step === 'open' || state.step === 'done') return state;
      // 提案への返事なら、PR がないと確かめた後の競合。読み取りの失敗では、未確認の送信を忘れない。
      const sent = state.step === 'confirm' ? null : state.sent;
      return { ...state, step: 'edit', pending: null, change: null, sent, stale: true, notice: '' };
    }
    case 'uncertain': {
      const { change } = state;
      if (!change?.preview) return state;
      return { ...state, sent: { preview: change.preview, digest: change.digest } };
    }
    case 'reread':
      return reread(state, action.settings);
    case 'proposed':
      return finish(state, action.proposal);
  }
}

function opened(project: string, settings: ProjectSettings): SettingsState {
  return { ...initialSettings, step: 'edit', project, settings, texts: textsOf(settings) };
}

function textsOf(settings: ProjectSettings): SettingsState['texts'] {
  return {
    project: originalText(settings, 'project'),
    repositories: originalText(settings, 'repositories'),
  };
}

function finish(state: SettingsState, proposal: SettingsProposal): SettingsState {
  return { ...state, ...untouched, ...settled, step: 'done', proposal };
}

/** 開いた設定と違う Git や枝への提案は、名前が同じでも確認の画面に進めない。 */
function checked(state: SettingsState, edit: ProjectEdit, change: ProjectChange): SettingsState {
  const { settings } = state;
  if (change.url === settings?.url && change.branch === settings.branch)
    return { ...state, ...settled, step: 'confirm', pending: edit, change };
  return {
    ...state,
    stale: true,
    notice: text(
      '提案先が、開いた設定の Git かブランチと違います。最新の設定を読み直して、提案先を確かめてください。',
      'The proposal would go to a different Git repository or branch from the settings you opened. Reload the latest settings and check the destination.',
    ),
  };
}

/** 版だけを新しくし、利用者が書いた内容は自動で置き換えない。 */
function reread(state: SettingsState, settings: ProjectSettings): SettingsState {
  const { sent, settings: before } = state;
  const next: SettingsState = { ...state, ...settled, step: 'edit', settings };
  if (state.moved || before?.url !== settings.url) {
    // 前の Git の PR は、新しい Git の一覧では探せない。
    const lost =
      sent && before
        ? text(
            `前に送った提案の結果は、まだ確認できていません。前の Git（${before.url}）の PR を GitHub で確かめてください。`,
            `The result of the proposal you sent earlier is still unconfirmed. Check the PRs of the previous Git repository (${before.url}) on GitHub.`,
          )
        : '';
    const changed = text(
      '登録先の Git が、開いたときと違います。',
      'The registered Git repository has changed since you opened these settings.',
    );
    if (!isDirty(state)) {
      const shown = text('今の設定を表示しています。', 'The current settings are shown.');
      return { ...opened(state.project, settings), notice: joinedText(lost, changed, shown) };
    }
    const blocked = text(
      '入力は前の Git の内容なので、このままでは提案できません。必要な内容を控えてから、変更を取り消してください。',
      'Your input is based on the previous repository, so it cannot be proposed as is. Copy anything you need, then discard the changes.',
    );
    return { ...next, moved: true, notice: joinedText(lost, changed, blocked) };
  }

  const made = sent ? settings.proposals.find((proposal) => isSent(sent, proposal)) : undefined;
  if (made) {
    // 内容が変わっていても、自分が送った PR として見せる。確認した内容のままとは伝えない。
    const same = made.digest === sent?.digest;
    return finish(next, same ? made : { ...made, altered: made.altered ?? {} });
  }

  const conflicts: DefinitionFile[] = [];
  const texts = { ...state.texts };
  for (const file of definitionFiles) {
    const old = originalText(before, file);
    const current = originalText(settings, file);
    if (texts[file] === old) texts[file] = current;
    else if (texts[file] !== current && current !== old) conflicts.push(file);
  }
  const known = settings.history.some(({ commit }) => commit === state.restore);
  const merged: SettingsState = { ...next, conflicts, texts, restore: known ? state.restore : '' };
  // PR の一覧を読めていない間は、ないとは言えない。別の内容で提案すると、2 件目になることがある。
  if (sent && settings.unwritable !== undefined) {
    merged.sent = sent;
    merged.stale = true;
  }
  return { ...merged, notice: noticeOf(merged, sent !== null, before.digest !== settings.digest) };
}

/** updated は、開いた後に今の設定が変わったか。戻す版を選んだままだと、その変更も元に戻る。 */
function noticeOf(state: SettingsState, missing: boolean, updated: boolean): Text {
  const notes: Text[] = [];
  if (state.sent)
    notes.push(
      text(
        '前に送った提案の結果は、まだ確認できていません。PR ができている場合があります。下の「ここから PR は作れません」の理由が解消してから、もう一度読み直してください。',
        'The result of the proposal you sent earlier is still unconfirmed. A PR may already exist. Reload again after the reason under “PRs cannot be created from here” below is resolved.',
      ),
    );
  else if (missing)
    notes.push(
      text(
        '前に送った変更は、今の提案の一覧にありません。提案するには、差分を確認し直してください。',
        'The change you sent earlier is not in the current list of proposals. To propose it, review the diff again.',
      ),
    );
  if (state.conflicts.length)
    notes.push(
      text(
        'ほかの変更が入っています。最新の原文と見比べて、必要な内容を編集中の原文に取り込んでください。',
        'Other changes have been made. Compare your text with the latest files and bring in what you need.',
      ),
    );
  else if (updated)
    notes.push(
      state.mode === 'restore' && state.restore
        ? text(
            '開いた後に、今の設定が変わりました。選んだ版に戻すと、その変更も元に戻ります。',
            'The current settings changed after you opened them. Restoring the selected version also undoes that change.',
          )
        : text(
            '開いた後に、今の設定が変わりました。自分が変えていないファイルは、最新の内容にしました。',
            'The current settings changed after you opened them. Files you have not edited now show the latest content.',
          ),
    );
  if (!notes.length)
    notes.push(
      isDirty(state)
        ? text(
            '最新の設定を読み直しました。入力は残しています。',
            'The latest settings were reloaded. Your input was kept.',
          )
        : text('最新の設定を表示しています。', 'The latest settings are shown.'),
    );
  return joinedText(...notes);
}

/** 自分が送った提案か。枝の名前に使う値は、確認値の先頭から作られる。内容は後から変えられるので比べない。 */
function isSent(sent: NonNullable<SettingsState['sent']>, { reference }: SettingsProposal): boolean {
  return reference !== '' && sent.preview.startsWith(reference);
}
