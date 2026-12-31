'use client';

import { Check, Eye, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Api } from '@/lib/api';
import { lookup } from '@/lib/lookup';
import type { Catalog, Detail, PagePreview, PageResult, PendingPage, Task } from '@/lib/types';
import { PageBody } from './artifact';
import { isConflict, isUnauthorized, isUncertain, messageOf, pageLink, pageState, splitRef } from './model';
import {
  ErrorText,
  Facts,
  Field,
  Fold,
  FormDialog,
  Hint,
  Notice,
  OuterLink,
  Prose,
  Section,
  selectClass,
  useOperation,
} from './parts';
import { previewPage, publishPage, reconcilePage, releasePage } from './requests';

function Receipt({ result }: { result: PageResult }) {
  const name = `${result.target} · 成果 r${splitRef(result.ref).revision}`;
  const link = pageLink(result.url);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="inline-flex items-center gap-1.5">
        <Check aria-hidden="true" className="size-4 text-success" />
        照合済み
      </span>
      {link ? (
        <OuterLink href={link}>{name}</OuterLink>
      ) : (
        <span className="wrap-anywhere">
          模擬 API · {name} · <code className="font-mono text-xs">{result.url}</code>
        </span>
      )}
      <span className="text-muted-foreground">資料版 {result.edition}</span>
    </div>
  );
}

export function PagesSection({
  api,
  detail,
  catalog,
  failure,
  refresh,
  onPreview,
  onReconcile,
  onRelease,
}: {
  api: Api;
  detail: Detail;
  catalog: Catalog;
  /** 直前の反映の失敗。確認画面を閉じた後も、次に確認するまで残す。 */
  failure: string;
  refresh: () => void;
  onPreview: (preview: PagePreview) => void;
  onReconcile: () => void;
  onRelease: () => void;
}) {
  const { task } = detail;
  const state = pageState(detail, catalog);
  const operation = useOperation();
  const [chosen, setChosen] = useState('');
  // 応答を待つ間に依頼が進んだ場合も、最新の版と比べる。
  const revision = useRef(task.revision);
  useEffect(() => {
    revision.current = task.revision;
  }, [task.revision]);
  if (state.kind === 'hidden') return null;

  const [latest, ...older] = [...(task.page_results ?? [])].reverse();
  const targets = state.kind === 'ready' ? state.targets : [];
  const target = targets.includes(chosen) ? chosen : (targets[0] ?? '');
  const preview = () =>
    void operation.run(async () => {
      try {
        const result = await previewPage(api, task.id, target, () => revision.current);
        if (operation.mounted()) onPreview(result);
      } catch (error) {
        refresh();
        throw error;
      }
    });

  return (
    <Section title="利用者向けページ">
      {latest && <Receipt result={latest} />}
      {older.length > 0 && (
        <Fold summary={`以前の照合 · ${older.length} 件`}>
          {older.map((result, index) => (
            <Receipt key={`${index} ${result.ref}`} result={result} />
          ))}
        </Fold>
      )}
      <ErrorText>{failure}</ErrorText>
      {state.kind === 'blocked' && <Hint>{state.reason}</Hint>}
      {state.kind === 'pending' && task.page_pending && (
        <>
          <Notice title="反映結果が未確認です">
            {`「${task.page_pending.target}」で資料版 ${task.page_pending.edition} を確認してください。再送はしません。`}
          </Notice>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onReconcile}>
              <RefreshCw aria-hidden="true" />
              結果を照合
            </Button>
            <Button variant="ghost" onClick={onRelease}>
              未反映の保留を解除
            </Button>
          </div>
        </>
      )}
      {state.kind === 'ready' && (
        <>
          <Hint>公開先と本文を確認してから反映します。根拠や内部向けの補足は送信しません。</Hint>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 sm:w-64">
              <Field label="公開先">
                {(props) => (
                  <select
                    {...props}
                    className={selectClass}
                    value={target}
                    disabled={operation.busy}
                    onChange={(event) => setChosen(event.target.value)}
                  >
                    {targets.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
            <Button variant="outline" disabled={operation.busy} onClick={preview}>
              <Eye aria-hidden="true" />
              {operation.busy ? '確認しています…' : '反映内容を確認'}
            </Button>
          </div>
          <ErrorText>{operation.error}</ErrorText>
        </>
      )}
    </Section>
  );
}

const actionNames: Record<PagePreview['action'], string> = {
  create: '子ページを作成する',
  update: 'ページを更新する',
  verify: '本文を照合する',
};

const providerNames: Record<PagePreview['provider'], string> = {
  confluence: 'Confluence',
  notion: 'Notion',
};

export function PublishDialog({
  api,
  task,
  preview,
  notify,
  refresh,
  onFailure,
  onClose,
}: {
  api: Api;
  task: Task;
  preview: PagePreview;
  notify: (message: string) => void;
  refresh: () => void;
  onFailure: (message: string) => void;
  onClose: () => void;
}) {
  const operation = useOperation();
  const submit = () =>
    void operation.run(async () => {
      onFailure('');
      try {
        await publishPage(api, task.id, preview);
        notify('反映済みの本文を確認しました');
      } catch (error) {
        if (isUnauthorized(error)) throw error;
        // 成否が分からない書き込みを押し直せないよう、確認画面ごと閉じて状態を取り直す。
        const message = isUncertain(error)
          ? '反映結果を確認できません。再送せず、最新の状態と履歴を確認してください。'
          : messageOf(error);
        onFailure(message);
        notify(message);
      }
      onClose();
      refresh();
    });
  // 知らない公開先を、知っている名前で示さない。
  const provider = lookup(providerNames, preview.provider) ?? preview.provider;
  const rows: [string, string][] = [
    ['公開先', `${preview.target} · ${provider}${preview.mock ? '（模擬 API）' : ''}`],
    ['接続先', preview.origin],
  ];
  if (preview.space) rows.push(['スペース', preview.space]);
  rows.push(['親ページ', preview.parent]);
  if (preview.previous) {
    rows.push(['反映先', `${preview.previous.id} · 前回の版 ${preview.previous.version}`]);
  }
  return (
    <FormDialog
      wide
      title="公開先と本文の確認"
      submit={lookup(actionNames, preview.action) ?? '反映する'}
      operation={operation}
      blocked={
        preview.revision === task.revision
          ? ''
          : '成果が変わりました。閉じて、もう一度反映内容を確認してください。'
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <Facts rows={rows} />
      {preview.internal && (
        <Notice title="点検資料は伏せています。">
          依頼文やリポジトリの内部情報が本文に含まれていないか確認してください。
        </Notice>
      )}
      <Prose>
        {preview.action === 'verify'
          ? '前回と同じ本文です。ページは変更しません。'
          : 'この題名と本文を送信します。根拠と内部向けの補足は含みません。'}
      </Prose>
      <PageBody page={preview.document} edition={preview.edition} />
    </FormDialog>
  );
}

/** 照合は読み取りだけ。待っている間にページの ID が判明したら、入力より優先する。 */
export function ReconcileDialog({
  api,
  task,
  notify,
  refresh,
  onDone,
  onClose,
}: {
  api: Api;
  task: Task;
  notify: (message: string) => void;
  refresh: () => void;
  onDone: () => void;
  onClose: () => void;
}) {
  const operation = useOperation();
  const [pageId, setPageId] = useState('');
  const [opened] = useState(task.page_pending);
  const pending = task.page_pending?.preview === opened?.preview ? task.page_pending : undefined;
  const submit = () =>
    void operation.run(async () => {
      try {
        await reconcilePage(api, task.id, task.revision, pending?.id ?? pageId);
      } catch (error) {
        if (isConflict(error)) refresh();
        throw error;
      }
      notify('反映済みの本文を確認しました');
      onDone();
      onClose();
      refresh();
    });
  return (
    <FormDialog
      title="反映結果の照合"
      submit="読み取って照合"
      operation={operation}
      blocked={pending ? '' : '照合の状態が変わりました。閉じて、最新の内容を確認してください。'}
      onSubmit={submit}
      onClose={onClose}
    >
      {opened && (
        <Prose>
          {`「${opened.target}」で資料版 ${opened.edition} と本文を照合します。ページは変更しません。`}
        </Prose>
      )}
      {pending?.id ? (
        <Hint>ページ ID：{pending.id}</Hint>
      ) : (
        <Field label="新しく作成されたページの ID">
          {(props) => (
            <Input
              {...props}
              required
              maxLength={36}
              autoComplete="off"
              value={pageId}
              onChange={(event) => setPageId(event.target.value)}
            />
          )}
        </Field>
      )}
    </FormDialog>
  );
}

function Confirmation({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: string;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        required
        className="mt-1 accent-primary"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {children}
    </label>
  );
}

/** 解除の前に人が確かめること。自動の確認だけで未反映と受け取られないよう、見落とすものも示す。 */
export function ReleaseChecks({
  pending,
  stopped,
  absent,
  onStopped,
  onAbsent,
}: {
  pending: PendingPage;
  stopped: boolean;
  absent: boolean;
  onStopped: (checked: boolean) => void;
  onAbsent: (checked: boolean) => void;
}) {
  return (
    <>
      <Prose>
        {`「${pending.target}」への資料版 ${pending.edition} が未反映のときだけ解除します。反映済みなら「結果を照合」を使ってください。`}
      </Prose>
      <Confirmation checked={stopped} onChange={onStopped}>
        反映を始めた画面・CLI・サービスで、この反映の処理が動いていないことを確認しました
      </Confirmation>
      <Confirmation checked={absent} onChange={onAbsent}>
        閲覧を制限されたページも見られる人が、公開先、改名・移動先、変更履歴、ゴミ箱を資料版で探し、どこにもないことを確認しました
      </Confirmation>
      <Hint>
        自動の確認では、改名・移動・編集されたページや、閲覧を制限されたページを見落とすことがあります。分からないことがあれば解除せず、保留を続けてください。
      </Hint>
      <Hint>
        確認のために公開先の権限を広げず、見られる人に依頼してください。解除しても再送はしません。確認したことは履歴に残ります。
      </Hint>
    </>
  );
}

/** 保留の解除だけを扱う。もう一度反映するときは、改めて内容の確認から始める。 */
export function ReleaseDialog({
  api,
  task,
  notify,
  refresh,
  onDone,
  onClose,
}: {
  api: Api;
  task: Task;
  notify: (message: string) => void;
  refresh: () => void;
  onDone: () => void;
  onClose: () => void;
}) {
  const operation = useOperation();
  const [stopped, setStopped] = useState(false);
  const [absent, setAbsent] = useState(false);
  const [opened] = useState(task.page_pending);
  const pending = task.page_pending?.preview === opened?.preview ? task.page_pending : undefined;
  const submit = () =>
    void operation.run(async () => {
      if (!pending) return;
      try {
        await releasePage(api, task.id, {
          revision: task.revision,
          edition: pending.edition,
          stopped,
          absent,
        });
      } catch (error) {
        // 応答だけを失い、解除は済んでいる場合もある。
        refresh();
        throw error;
      }
      notify('保留を解除しました。再送はしていません');
      onDone();
      onClose();
      refresh();
    });
  return (
    <FormDialog
      title="未反映の保留を解除"
      submit="保留を解除"
      operation={operation}
      blocked={pending ? '' : '保留の状態が変わりました。閉じて、最新の内容を確認してください。'}
      onSubmit={submit}
      onClose={onClose}
    >
      {opened && (
        <ReleaseChecks
          pending={opened}
          stopped={stopped}
          absent={absent}
          onStopped={setStopped}
          onAbsent={setAbsent}
        />
      )}
    </FormDialog>
  );
}
