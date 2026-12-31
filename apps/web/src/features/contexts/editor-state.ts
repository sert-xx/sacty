import { type Text, text } from '@/lib/locale';
import {
  type ContextChange,
  type ContextEdit,
  type ContextLayer,
  type EditorData,
  fileNames,
  type GitDocument,
  originalText,
  writeMode,
} from './model';

// 管理トークンはこの状態に入れない。
export interface EditorState {
  step: 'open' | 'edit' | 'confirm' | 'done';
  profile: string;
  data: EditorData;
  layer: string;
  file: string;
  creating: boolean;
  text: string;
  // 差分を確認した内容そのもの。保存ではこれだけを送る。
  pending: ContextEdit | null;
  change: ContextChange | null;
  stale: boolean;
  /** 画面の案内。言語を替えても読めるよう、対訳のまま持つ。 */
  notice: Text | '';
  latest: string | null;
}

export type EditorAction =
  | { type: 'profile'; profile: string }
  | { type: 'opened'; data: EditorData }
  | { type: 'choose' }
  | { type: 'layer'; name: string }
  | { type: 'file'; name: string }
  | { type: 'create' }
  | { type: 'path'; path: string }
  | { type: 'text'; text: string }
  | { type: 'revert' }
  | { type: 'previewed'; edit: ContextEdit; change: ContextChange }
  | { type: 'back'; stale?: boolean }
  | { type: 'reread'; data: EditorData }
  | { type: 'saved'; change: ContextChange };

const empty: EditorData = { layers: [], documents: [] };
const settled = { pending: null, change: null, stale: false, notice: '', latest: null } as const;

const notices = {
  missing: text(
    '編集していた層が最新の設定にありません。本文を控えてから、規約を選び直してください。',
    'The layer you were editing is not in the latest settings. Copy your content, then choose the rules again.',
  ),
  reread: text('最新の版を読み直しました。', 'Reloaded the latest version.'),
  deleted: text(
    '選んでいたファイルは、最新の版で削除されています。',
    'The file you selected has been deleted in the latest version.',
  ),
  recreate: text(
    '最新の版ではこのファイルが削除されています。保存すると新しいファイルになります。',
    'This file has been deleted in the latest version. Saving will create it as a new file.',
  ),
  latest: text('最新の本文を表示しました。', 'Showing the latest content.'),
  applied: text(
    '編集中の本文は、最新の版に反映済みです。',
    'Your edited content is already in the latest version.',
  ),
  kept: text(
    '最新の版を読み直しました。編集中の本文は残しています。',
    'Reloaded the latest version. Your edited content has been kept.',
  ),
  changed: text(
    'ほかの変更が入っています。最新の本文と見比べて、必要な内容を編集中の本文に取り込んでください。',
    'Other changes have been made. Compare your content with the latest version and add anything you need to your edits.',
  ),
};

export function initialEditor(profile: string): EditorState {
  return {
    step: 'open',
    profile,
    data: empty,
    layer: '',
    file: '',
    creating: false,
    text: '',
    ...settled,
  };
}

export function layerOf(state: EditorState): ContextLayer | undefined {
  return state.data.layers.find((layer) => layer.name === state.layer);
}

export function documentOf(state: EditorState): GitDocument | undefined {
  return findDocument(state.data, state.layer);
}

export function isDirty(state: EditorState): boolean {
  if (state.step !== 'edit' && state.step !== 'confirm') return false;
  if (state.creating) return Boolean(state.file || state.text);
  return state.text !== originalText(documentOf(state), state.file);
}

export function editOf(state: EditorState): ContextEdit | null {
  const document = documentOf(state);
  if (!document) return null;
  return {
    profile: state.profile,
    layer: state.layer,
    commit: document.version.commit,
    file: state.file,
    text: state.text,
  };
}

export function reduceEditor(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'profile':
      return { ...state, profile: action.profile };
    case 'opened': {
      const next = { ...state, ...settled, step: 'edit' as const, data: action.data };
      return selectLayer(next, action.data.layers[0]?.name ?? '');
    }
    case 'choose':
      return initialEditor(state.profile);
    case 'layer':
      return selectLayer({ ...state, ...settled }, action.name);
    case 'file':
      return {
        ...state,
        ...settled,
        file: action.name,
        creating: false,
        text: originalText(documentOf(state), action.name),
      };
    case 'create':
      return { ...state, ...settled, file: '', creating: true, text: '' };
    case 'path':
      return { ...state, file: action.path };
    case 'text':
      return { ...state, text: action.text };
    case 'revert':
      if (state.creating) return selectLayer({ ...state, ...settled }, state.layer);
      return { ...state, ...settled, text: originalText(documentOf(state), state.file) };
    case 'previewed':
      return {
        ...state,
        ...settled,
        step: 'confirm',
        pending: action.edit,
        change: action.change,
      };
    case 'back':
      // 使えなくなったプレビューは残さない。編集中の本文は残す。
      return {
        ...state,
        step: 'edit',
        pending: null,
        change: null,
        stale: state.stale || Boolean(action.stale),
      };
    case 'reread':
      return reread(state, action.data);
    case 'saved':
      return { ...state, ...settled, step: 'done', change: action.change };
  }
}

function findDocument(data: EditorData, layer: string): GitDocument | undefined {
  return data.documents.find((document) => document.version.name === layer);
}

function selectLayer(state: EditorState, name: string): EditorState {
  const document = findDocument(state.data, name);
  const file = fileNames(document)[0] ?? '';
  const layer = state.data.layers.find((item) => item.name === name);
  return {
    ...state,
    layer: name,
    file,
    creating: !file && writeMode(layer) !== 'readonly',
    text: originalText(document, file),
  };
}

// 版だけを新しくし、利用者が書いた本文は自動で置き換えない。
function reread(state: EditorState, data: EditorData): EditorState {
  const before = documentOf(state);
  const after = findDocument(data, state.layer);
  if (!after) return { ...state, stale: true, notice: notices.missing };
  const next: EditorState = { ...state, ...settled, step: 'edit', data };
  const old = state.creating ? '' : originalText(before, state.file);
  const exists = Boolean(state.file) && fileNames(after).includes(state.file);
  const current = originalText(after, state.file);
  if (!exists) {
    if (state.creating) return { ...next, notice: notices.reread };
    if (state.text === old) return { ...selectLayer(next, state.layer), notice: notices.deleted };
    return { ...next, creating: true, notice: notices.recreate };
  }
  if (!state.creating && state.text === old) return { ...next, text: current, notice: notices.latest };
  if (current === state.text) return { ...next, creating: false, notice: notices.applied };
  if (current === old && !state.creating) return { ...next, notice: notices.kept };
  return { ...next, creating: false, latest: current, notice: notices.changed };
}
