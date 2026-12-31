'use client';

import { type FormEvent, useEffect, useId, useReducer, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Guard } from '@/features/contexts/guard';
import { ErrorText, Field, selectClass } from '@/features/contexts/parts';
import { tokenProblem } from '@/features/contexts/requests';
import { projectLabel, registration } from '@/lib/projects';
import { saveFile } from '@/lib/save-file';
import { chosenProject, downloads, registeredNames, type SettingsCatalog } from './model';
import { Confirmation, Current, Draft, HowToRegister, Note, ProposalFacts } from './parts';
import {
  checkChange,
  describeSettingsFailure,
  proposeChange,
  readSettings,
  type SettingsApi,
} from './requests';
import { draftProblem, editOf, initialSettings, isDirty, reduceSettings } from './state';

export interface ProjectSettingsEditorProps {
  api: SettingsApi;
  catalog: SettingsCatalog;
  /** 規約の表示と共通の選択。開いた後の編集先は、この値が変わっても替わらない。 */
  project: string;
  onProject: (name: string) => void;
  onGuard: (guard: Guard) => void;
  /** Git の今の設定を読んだか、変わったと分かった。ほかの表示が前に読んだ内容は古くなり得る。 */
  onGit: () => void;
}

const titles = {
  open: 'プロジェクトの設定を開く',
  edit: 'プロジェクトの設定',
  confirm: '設定の変更を確認',
  done: '設定変更の提案',
};

export function ProjectSettingsEditor({
  api,
  catalog,
  project: picked,
  onProject,
  onGuard,
  onGit,
}: ProjectSettingsEditorProps) {
  const id = useId();
  const [state, dispatch] = useReducer(reduceSettings, initialSettings);
  // 管理トークンはこの部品のメモリーだけに置き、ダイアログを閉じると破棄する。
  const [admin, setAdmin] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState<'' | 'reading' | 'sending'>('');
  const [error, setError] = useState('');
  const [turn, setTurn] = useState(0);
  const request = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(false);

  const { change, proposal, sent, settings, step } = state;
  const dirty = isDirty(state);
  const project = chosenProject(catalog, picked);

  // 読み取りは画面と一緒に止める。送信は止められないので、遅れて届いた結果だけを捨てる。
  useEffect(() => () => request.current?.abort(), []);

  const guard: Guard = busy === 'sending' ? 'saving' : sent ? 'unsettled' : dirty ? 'dirty' : 'idle';
  useEffect(() => {
    onGuard(guard);
    return () => onGuard('idle');
  }, [guard, onGuard]);

  // 処理中は入力欄が使えなくなるため、結果が出た位置へフォーカスを移す。
  useEffect(() => {
    if (shown.current) heading.current?.focus();
    shown.current = true;
  }, [step, turn]);

  async function run(kind: 'reading' | 'sending', work: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(kind);
    setError('');
    try {
      await work(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) fail(cause, kind);
    } finally {
      request.current = null;
      setBusy('');
      setTurn((count) => count + 1);
    }
  }

  function fail(cause: unknown, kind: 'reading' | 'sending') {
    const failure = describeSettingsFailure(cause, kind === 'sending' ? 'send' : 'check');
    if (failure.kind === 'denied') {
      setAdmin('');
      setAccepted(false);
    } else if (failure.kind === 'stale') {
      dispatch({ type: 'conflict' });
      onGit();
    } else if (failure.kind === 'unknown') {
      dispatch({ type: 'uncertain' });
    } else if (failure.kind === 'refused' && kind === 'sending' && !sent) {
      // 結果が不明な送信の後なら、確認した内容を残して照合を続けられるようにする。
      dispatch({ type: 'back' });
    }
    setError(failure.message);
  }

  function refuse(problem: string) {
    setError(problem);
    setTurn((count) => count + 1);
  }

  const missingToken = () => (accepted ? '' : tokenProblem(admin));

  function load(target: string, type: 'opened' | 'reread') {
    const problem = missingToken();
    if (problem) return refuse(problem);
    void run('reading', async (signal) => {
      const latest = await readSettings(api, target, admin, signal);
      if (signal.aborted) return;
      setAccepted(true);
      if (type === 'opened') dispatch({ type: 'opened', project: target, settings: latest });
      else dispatch({ type: 'reread', settings: latest });
      onGit();
    });
  }

  function check() {
    const problem = missingToken() || draftProblem(state);
    const edit = editOf(state);
    if (problem || !edit) return refuse(problem || '設定を開き直してください。');
    void run('reading', async (signal) => {
      const result = await checkChange(api, state.project, edit, admin, signal);
      if (signal.aborted) return;
      setAccepted(true);
      dispatch({ type: 'checked', edit, change: result });
    });
  }

  function send() {
    const { pending } = state;
    const preview = change?.preview;
    if (!pending || !preview) return;
    const problem = missingToken();
    if (problem) return refuse(problem);
    void run('sending', async (signal) => {
      const result = await proposeChange(api, state.project, pending, preview, admin);
      if (signal.aborted) return;
      setAccepted(true);
      dispatch({ type: 'proposed', proposal: result });
      // 照合で見つかった PR は、すでにマージされている場合がある。反映されたかは Git を読んで確かめる。
      onGit();
    });
  }

  const blocked = state.stale || state.moved;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (step === 'open' && project && !registration(catalog, project)?.fault) load(project, 'opened');
    else if (step === 'edit' && !blocked) check();
  }

  function dispatchBack(type: 'back' | 'choose' | 'revert') {
    setError('');
    dispatch({ type });
    setTurn((count) => count + 1);
  }

  if (step === 'open' && !catalog.manage)
    return (
      <div className="grid min-w-0 gap-5">
        <Note title="この画面では、設定を変更できません">
          <p>
            管理用の認証が用意されていません。運用者が用意して再起動すると、ここから変更を提案できます。急ぐ場合は、プロジェクトの編集者が登録した
            Git で直接変更してください。
          </p>
        </Note>
        <HowToRegister open={!registeredNames(catalog).length} />
      </div>
    );
  if (step === 'open' && !registeredNames(catalog).length)
    return (
      <div className="grid min-w-0 gap-5">
        <p className="text-sm leading-6">
          Git の URL で登録したプロジェクトがありません。登録すると、ここで設定を確認し、変更を提案できます。
        </p>
        <HowToRegister open />
      </div>
    );

  const entry = registration(catalog, project);
  const files = change ? downloads(state.project, change) : [];
  return (
    <form autoComplete="off" noValidate onSubmit={submit} className="min-w-0">
      <fieldset disabled={Boolean(busy)} className="grid min-w-0 gap-5">
        <h3 ref={heading} tabIndex={-1} className="text-sm font-medium wrap-anywhere outline-none">
          {titles[step]}
          {step === 'open' ? '' : ` · ${projectLabel(catalog, state.project)}`}
        </h3>
        <ErrorText>{error}</ErrorText>
        {state.notice && step === 'edit' ? (
          <p role="status" className="border-l-2 border-primary pl-3 text-sm leading-relaxed">
            {state.notice}
          </p>
        ) : null}
        {accepted ? null : (
          <Field
            id={`${id}-admin`}
            label="管理トークン"
            hint="接続トークンとは別の認証です。この画面を閉じると破棄します。"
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
          <>
            {picked && !registration(catalog, picked) ? (
              <p className="text-sm leading-6 wrap-anywhere text-muted-foreground">
                {picked} は運用設定に直接書いたプロジェクトなので、ここでは変更できません。
              </p>
            ) : null}
            <Field
              id={`${id}-project`}
              label="設定を開くプロジェクト"
              hint="Git の URL で登録したプロジェクトを選べます。変更は、差分を確認してからドラフト PR で提案します。"
            >
              <select
                id={`${id}-project`}
                className={selectClass}
                value={project}
                aria-describedby={`${id}-project-hint`}
                onChange={(event) => onProject(event.target.value)}
              >
                {project ? null : <option value="">選んでください</option>}
                {registeredNames(catalog).map((name) => (
                  <option key={name} value={name}>
                    {projectLabel(catalog, name)}
                  </option>
                ))}
              </select>
            </Field>
            {entry?.url ? <p className="text-sm wrap-anywhere">登録した Git · {entry.url}</p> : null}
            {entry?.fault ? (
              <Note title="このプロジェクトの設定は開けません">
                <p>{entry.fault.message}</p>
              </Note>
            ) : null}
          </>
        ) : null}
        {step === 'edit' && settings ? (
          <>
            <Current settings={settings} />
            <Draft id={id} settings={settings} state={state} dispatch={dispatch} />
          </>
        ) : null}
        {step === 'confirm' && change ? (
          <Confirmation change={change} restoring={state.pending?.restore !== undefined} />
        ) : null}
        {step === 'done' && proposal && settings ? (
          <ProposalFacts proposal={proposal} destination={settings.url} />
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          {step === 'open' ? (
            <Button type="submit" disabled={!project || Boolean(entry?.fault)}>
              今の設定を開く
            </Button>
          ) : null}
          {step === 'edit' ? (
            <>
              {!dirty ? (
                <Button key="choose" variant="ghost" onClick={() => dispatchBack('choose')}>
                  プロジェクトを選び直す
                </Button>
              ) : sent ? null : (
                <Button key="revert" variant="ghost" onClick={() => dispatchBack('revert')}>
                  変更を取り消す
                </Button>
              )}
              <Button
                key="reread"
                variant={state.stale ? 'default' : 'outline'}
                onClick={() => load(state.project, 'reread')}
              >
                最新の設定を読み直す
              </Button>
              {blocked ? null : (
                <Button key="check" type="submit" disabled={!dirty}>
                  差分と影響を確認
                </Button>
              )}
            </>
          ) : null}
          {step === 'confirm' && change ? (
            <>
              <Button key="back" variant="outline" onClick={() => dispatchBack('back')}>
                {sent ? '照合せずに編集に戻る' : '編集に戻る'}
              </Button>
              {files.map(({ name, text }) => (
                <Button
                  key={name}
                  variant={change.preview ? 'outline' : 'default'}
                  className="max-w-full"
                  onClick={() => saveFile(name, text)}
                >
                  {change.diff === undefined ? `${name} を受け取る` : '差分を受け取る'}
                </Button>
              ))}
              {change.preview ? (
                <Button
                  key="send"
                  // 差分の確認ボタンの連打が、そのまま書き込みにならないようにする。
                  onClick={(event) => {
                    if (event.detail < 2) send();
                  }}
                >
                  {sent ? '提案の結果を確認する' : 'ドラフト PR で提案'}
                </Button>
              ) : null}
            </>
          ) : null}
          {step === 'done' ? (
            <Button key="again" variant="outline" onClick={() => load(state.project, 'opened')}>
              今の設定と提案の状態を見る
            </Button>
          ) : null}
        </div>
      </fieldset>
      {/* 中止だけは、処理中も押せるようにする。送信は取り消せないので出さない。 */}
      <div className="mt-3 flex min-h-8 flex-wrap items-center justify-end gap-2">
        <span role="status" className="text-xs text-muted-foreground">
          {busy === 'sending' ? '提案を送り、結果を確かめています…' : busy ? 'Git を確認しています…' : ''}
        </span>
        {busy === 'reading' ? (
          <Button variant="ghost" size="sm" onClick={() => request.current?.abort()}>
            中止
          </Button>
        ) : null}
      </div>
      {step === 'open' ? <HowToRegister /> : null}
    </form>
  );
}
