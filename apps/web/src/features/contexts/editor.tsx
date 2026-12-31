'use client';

import { ExternalLinkIcon } from 'lucide-react';
import { type Dispatch, type FormEvent, useEffect, useId, useReducer, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { layerPlace } from '@/features/guidance/model';
import { read, say, type Text, text } from '@/lib/locale';
import {
  documentOf,
  type EditorAction,
  type EditorState,
  editOf,
  initialEditor,
  isDirty,
  layerOf,
  reduceEditor,
} from './editor-state';
import {
  type ContextChange,
  draftProblem,
  earlierPull,
  earlierPullText,
  fileNames,
  savedUrl,
  shortId,
  writeMode,
} from './model';
import { Diff, ErrorText, Field, Prose, selectClass } from './parts';
import {
  type ContextApi,
  describeFailure,
  type Failure,
  noticeText,
  openLayers,
  previewEdit,
  saveEdit,
  tokenFault,
} from './requests';

// 親のダイアログは、保存中は閉じず、編集中は破棄してよいかを確かめる。
export type Guard = 'idle' | 'dirty' | 'saving';

export interface ContextEditorProps {
  api: ContextApi;
  profiles: string[];
  preferred?: string;
  notify: (message: Text | string) => void;
  refresh: () => void;
  onGuard: (guard: Guard) => void;
  /** Git の今の内容を読んだか、変わった可能性がある。ほかの表示が前に読んだ内容は古くなり得る。 */
  onGit: () => void;
}

const titles = {
  open: text('編集する規約を開く', 'Open rules to edit'),
  edit: text('Git の規約を編集', 'Edit Git rules'),
  confirm: text('規約の変更を確認', 'Review rule changes'),
  done: text('Git に保存しました', 'Saved to Git'),
};
const writeHints = {
  readonly: text('読み取り専用の層です。', 'This layer is read-only.'),
  direct: text(
    '指定したブランチにコミットします。実行中の依頼は変更されません。',
    'Changes are committed to the configured branch. Running tasks are not affected.',
  ),
  pull_request: text(
    '変更はドラフト PR になります。マージ後の依頼から反映します。',
    'Changes become a draft PR. They apply to tasks created after it is merged.',
  ),
};
const layerMissing = text('規約の層を選び直してください。', 'Select the rule layer again.');

export function ContextEditor({
  api,
  profiles,
  preferred = '',
  notify,
  refresh,
  onGuard,
  onGit,
}: ContextEditorProps) {
  const id = useId();
  const [state, dispatch] = useReducer(
    reduceEditor,
    profiles.includes(preferred) ? preferred : (profiles[0] ?? ''),
    initialEditor,
  );
  // 管理トークンはこの部品のメモリーだけに置き、ダイアログを閉じると破棄する。
  const [admin, setAdmin] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState<'' | 'reading' | 'saving'>('');
  // 文ではなく元の案内を持つ。言語を替えると文だけが変わり、下のフォーカスの移動は起きない。
  const [error, setError] = useState<Text | Failure | ''>('');
  const running = useRef(false);
  const life = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => controller.abort();
  }, []);

  const guard: Guard = busy === 'saving' ? 'saving' : isDirty(state) ? 'dirty' : 'idle';
  useEffect(() => {
    onGuard(guard);
    return () => onGuard('idle');
  }, [guard, onGuard]);

  // 送信で入力欄が使えなくなるため、結果が出た位置へフォーカスを移す。
  useEffect(() => {
    if (shown.current) heading.current?.focus();
    shown.current = true;
  }, [state.step, error]);

  async function run(kind: 'reading' | 'saving', work: (signal: AbortSignal) => Promise<void>) {
    const signal = life.current?.signal;
    if (running.current || !signal || signal.aborted) return;
    running.current = true;
    setBusy(kind);
    setError('');
    try {
      await work(signal);
    } catch (cause) {
      if (signal.aborted) return;
      const failure = describeFailure(cause, kind === 'saving' ? 'save' : 'check');
      if (failure.denied) {
        setAdmin('');
        setAccepted(false);
      }
      if (kind === 'saving' || failure.stale) dispatch({ type: 'back', stale: failure.stale });
      // 結果が不明な保存も、書き込めている場合がある。
      if (failure.stale) onGit();
      setError(failure);
    } finally {
      running.current = false;
      if (!signal.aborted) setBusy('');
    }
  }

  function load(type: 'opened' | 'reread') {
    const problem = accepted ? '' : tokenFault(admin);
    if (problem) return setError(problem);
    void run('reading', async (signal) => {
      const data = await openLayers(api, state.profile, admin, signal);
      if (signal.aborted) return;
      setAccepted(true);
      dispatch({ type, data });
      onGit();
    });
  }

  function check() {
    const problem =
      (accepted ? '' : tokenFault(admin)) ||
      draftProblem(documentOf(state), state.file, state.text, state.creating);
    const edit = editOf(state);
    if (problem || !edit) return setError(problem || layerMissing);
    void run('reading', async (signal) => {
      const change = await previewEdit(api, edit, admin, signal);
      if (signal.aborted) return;
      setAccepted(true);
      dispatch({ type: 'previewed', edit, change });
    });
  }

  function save() {
    const { pending, change } = state;
    if (!pending || !change) return;
    void run('saving', async (signal) => {
      const result = await saveEdit(api, pending, change.preview, admin);
      if (signal.aborted) return;
      dispatch({ type: 'saved', change: result });
      onGit();
      notify(
        earlierPullText(result) ||
          (result.policy === 'pull_request'
            ? text(
                'ドラフト PR を作成しました。マージ後の依頼から反映されます。',
                'Draft PR created. It applies to tasks created after it is merged.',
              )
            : text(
                'Git に保存しました。変更は新しい依頼から反映されます。',
                'Saved to Git. The changes apply to new tasks.',
              )),
      );
      refresh();
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (state.step === 'open') load('opened');
    else if (state.step === 'edit' && !state.stale && writeMode(layerOf(state)) !== 'readonly') check();
  }

  const { step, change } = state;
  return (
    <form autoComplete="off" noValidate onSubmit={submit} className="min-w-0">
      <fieldset disabled={Boolean(busy)} className="grid min-w-0 gap-5">
        <h3 ref={heading} tabIndex={-1} className="text-sm font-medium outline-none">
          {step === 'done' && change && earlierPull(change)
            ? say('作成済みの PR がありました', 'A PR already exists')
            : read(titles[step])}
        </h3>
        <ErrorText>{noticeText(error)}</ErrorText>
        {accepted ? null : (
          <Field
            id={`${id}-admin`}
            label={say('管理トークン', 'Admin token')}
            hint={say(
              '接続トークンとは別の認証です。この画面を閉じると破棄します。',
              'This is separate from the connection token. It is discarded when you close this window.',
            )}
          >
            <Input
              id={`${id}-admin`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={admin}
              aria-describedby={`${id}-admin-hint`}
              onChange={(event) => setAdmin(event.target.value)}
            />
          </Field>
        )}
        {step === 'open' ? (
          <Field
            id={`${id}-profile`}
            label={say('規約', 'Rules')}
            hint={say(
              '変更は差分を確認してから Git に保存します。Git の URL で登録したプロジェクトの設定は「プロジェクトの設定」で、実行先などの運用設定は運用者が設定ファイルで変更します。',
              'You review the diff before changes are saved to Git. Settings for projects registered by Git URL are changed under “Project settings”. Operators change backends and other operational settings in the configuration file.',
            )}
          >
            <select
              id={`${id}-profile`}
              className={selectClass}
              value={state.profile}
              onChange={(event) => dispatch({ type: 'profile', profile: event.target.value })}
            >
              {profiles.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </Field>
        ) : null}
        {step === 'edit' ? <Draft id={id} state={state} dispatch={dispatch} /> : null}
        {step === 'confirm' && change ? <Confirmation state={state} change={change} /> : null}
        {step === 'done' && change ? <Saved change={change} /> : null}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          <span role="status" className="mr-auto text-xs text-muted-foreground">
            {busy === 'saving'
              ? say('Git に保存しています…', 'Saving to Git…')
              : busy
                ? say('確認しています…', 'Checking…')
                : ''}
          </span>
          {step === 'open' ? <Button type="submit">{say('規約を開く', 'Open rules')}</Button> : null}
          {step === 'edit' ? (
            <EditActions state={state} dispatch={dispatch} reread={() => load('reread')} />
          ) : null}
          {step === 'confirm' && change ? (
            <>
              <Button key="back" variant="outline" onClick={() => dispatch({ type: 'back' })}>
                {say('編集に戻る', 'Back to editing')}
              </Button>
              <Button
                key="save"
                // 差分の確認ボタンの連打が、そのまま書き込みにならないようにする。
                onClick={(event) => {
                  if (event.detail < 2) save();
                }}
              >
                {change.policy === 'pull_request'
                  ? say('ドラフト PR を作成', 'Create draft PR')
                  : say('Git にコミット', 'Commit to Git')}
              </Button>
            </>
          ) : null}
          {step === 'done' ? (
            <Button key="again" variant="outline" onClick={() => dispatch({ type: 'choose' })}>
              {say('規約を選び直す', 'Choose other rules')}
            </Button>
          ) : null}
        </div>
      </fieldset>
    </form>
  );
}

function EditActions({
  state,
  dispatch,
  reread,
}: {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  reread: () => void;
}) {
  const dirty = isDirty(state);
  const readonly = writeMode(layerOf(state)) === 'readonly';
  return (
    <>
      {dirty ? (
        <Button key="revert" variant="ghost" onClick={() => dispatch({ type: 'revert' })}>
          {say('変更を取り消す', 'Discard changes')}
        </Button>
      ) : (
        <Button key="choose" variant="ghost" onClick={() => dispatch({ type: 'choose' })}>
          {say('規約を選び直す', 'Choose other rules')}
        </Button>
      )}
      <Button key="reread" variant={state.stale ? 'default' : 'outline'} onClick={reread}>
        {say('最新の版を読み直す', 'Reload latest version')}
      </Button>
      {readonly || state.stale ? null : (
        <Button key="check" type="submit" disabled={!dirty}>
          {say('差分を確認', 'Review diff')}
        </Button>
      )}
    </>
  );
}

function Draft({ id, state, dispatch }: { id: string; state: EditorState; dispatch: Dispatch<EditorAction> }) {
  const layer = layerOf(state);
  const document = documentOf(state);
  const mode = writeMode(layer);
  const dirty = isDirty(state);
  return (
    <>
      {state.notice ? (
        <p role="status" className="border-l-2 border-primary pl-3 text-sm leading-relaxed">
          {read(state.notice)}
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${id}-layer`} label={say('Git の層', 'Git layer')}>
          <select
            id={`${id}-layer`}
            className={selectClass}
            value={state.layer}
            disabled={dirty}
            onChange={(event) => dispatch({ type: 'layer', name: event.target.value })}
          >
            {state.data.layers.map((item) => (
              <option key={item.name}>{item.name}</option>
            ))}
          </select>
        </Field>
        <Field id={`${id}-file`} label={say('ファイル', 'File')}>
          <select
            id={`${id}-file`}
            className={selectClass}
            value={state.creating ? '' : state.file}
            disabled={dirty}
            onChange={(event) =>
              dispatch(event.target.value ? { type: 'file', name: event.target.value } : { type: 'create' })
            }
          >
            {fileNames(document).map((name) => (
              <option key={name}>{name}</option>
            ))}
            {mode !== 'readonly' || state.creating ? (
              <option value="">{say('新しいファイル', 'New file')}</option>
            ) : null}
          </select>
        </Field>
      </div>
      {dirty ? (
        <p className="text-xs text-muted-foreground">
          {say(
            'ほかの層やファイルを選ぶには、先に変更を保存するか取り消してください。',
            'To select another layer or file, first save or discard your changes.',
          )}
        </p>
      ) : null}
      {state.creating ? (
        <Field id={`${id}-path`} label={say('新しいファイルのパス', 'Path of the new file')}>
          <Input
            id={`${id}-path`}
            className="font-mono"
            placeholder="knowledge/glossary.md"
            spellCheck={false}
            value={state.file}
            onChange={(event) => dispatch({ type: 'path', path: event.target.value })}
          />
        </Field>
      ) : null}
      {layer && document ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {layerPlace(layer)} · <code className="font-mono">{shortId(document.version.commit, 12)}</code>
        </p>
      ) : null}
      <Field id={`${id}-text`} label={say('本文', 'Content')} hint={read(writeHints[mode])}>
        <Textarea
          id={`${id}-text`}
          className="max-h-[50dvh] min-h-64 leading-7"
          value={state.text}
          readOnly={mode === 'readonly'}
          aria-describedby={`${id}-text-hint`}
          onChange={(event) => dispatch({ type: 'text', text: event.target.value })}
        />
      </Field>
      {state.latest !== null ? (
        <details open className="min-w-0 border-y border-border py-3">
          <summary className="cursor-pointer text-sm font-medium">
            {say('最新の本文', 'Latest content')}
          </summary>
          <div className="max-h-[40dvh] overflow-y-auto pt-3">
            <Prose>{state.latest}</Prose>
          </div>
        </details>
      ) : null}
    </>
  );
}

function Confirmation({ state, change }: { state: EditorState; change: ContextChange }) {
  const layer = layerOf(state);
  const base = <code className="font-mono">{shortId(change.base, 12)}</code>;
  return (
    <>
      <div className="grid gap-1 text-sm wrap-anywhere">
        <p className="font-mono font-medium">{change.path}</p>
        <p className="text-xs text-muted-foreground">
          {layer ? `${layer.github || say('ローカル Git', 'Local Git')} · ${layer.ref} · ` : ''}
          {say(<>{base} からの差分</>, <>Diff from {base}</>)}
        </p>
      </div>
      <Diff>{change.diff}</Diff>
      <p className="text-sm leading-relaxed text-muted-foreground">
        {change.policy === 'pull_request'
          ? say(
              'まだ書き込んでいません。確定すると、この差分でドラフト PR を作成します。保存後の取り消しは Git で行います。',
              'Nothing has been written yet. Confirming creates a draft PR with this diff. To undo it after saving, use Git.',
            )
          : say(
              'まだ書き込んでいません。確定すると、この差分を上のブランチに直接コミットします。保存後の取り消しは Git で行います。',
              'Nothing has been written yet. Confirming commits this diff directly to the branch above. To undo it after saving, use Git.',
            )}
      </p>
    </>
  );
}

function Saved({ change }: { change: ContextChange }) {
  const url = savedUrl(change.url);
  return (
    <div className="grid justify-items-start gap-2 text-sm wrap-anywhere">
      <p className="font-mono">{change.path}</p>
      {change.commit ? (
        <p className="text-xs text-muted-foreground">
          {say('コミット', 'Commit')} <code className="font-mono">{shortId(change.commit, 12)}</code>
        </p>
      ) : null}
      <p className="leading-relaxed">
        {earlierPull(change) ||
          (change.policy === 'pull_request'
            ? say(
                'ドラフト PR を作成しました。マージ後の新しい依頼から反映されます。',
                'Draft PR created. It applies to new tasks created after it is merged.',
              )
            : say(
                '新しい依頼から反映されます。実行中の依頼は変更されません。',
                'The changes apply to new tasks. Running tasks are not affected.',
              ))}
      </p>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-sm text-primary underline underline-offset-4"
        >
          {say('GitHub で確認', 'View on GitHub')}
          <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
        </a>
      ) : null}
    </div>
  );
}
