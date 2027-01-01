'use client';

import { Check, Eye, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { type Api, ApiError } from '@/lib/api';
import { read, say, type Text, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { Catalog, Detail, PagePreview, PageResult, PendingPage, Task } from '@/lib/types';
import { PageBody } from './artifact';
import {
  type Failure,
  isConflict,
  isUnauthorized,
  isUncertain,
  messageOf,
  NoticeError,
  pageLink,
  pageState,
  splitRef,
} from './model';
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

/** ページに載る版の表記は、画面の言語によらず日本語。英語の案内でも、探せるようにその表記を示す。 */
const editionMark = (edition: string): string => `document version ${edition} (shown as “資料版 ${edition}”)`;

function Receipt({ result }: { result: PageResult }) {
  const name = `${result.target} · ${say('成果', 'Result')} r${splitRef(result.ref).revision}`;
  const link = pageLink(result.url);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="inline-flex items-center gap-1.5">
        <Check aria-hidden="true" className="size-4 text-success" />
        {say('照合済み', 'Verified')}
      </span>
      {link ? (
        <OuterLink href={link}>{name}</OuterLink>
      ) : (
        <span className="wrap-anywhere">
          {say('模擬 API', 'Mock API')} · {name} · <code className="font-mono text-xs">{result.url}</code>
        </span>
      )}
      <span className="text-muted-foreground">
        {say('資料版', 'Document version')} {result.edition}
      </span>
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
    <Section title={say('利用者向けページ', 'User-facing pages')}>
      {latest && <Receipt result={latest} />}
      {older.length > 0 && (
        <Fold summary={say(`以前の照合 · ${older.length} 件`, `Earlier verifications · ${older.length}`)}>
          {older.map((result, index) => (
            <Receipt key={`${index} ${result.ref}`} result={result} />
          ))}
        </Fold>
      )}
      <ErrorText>{failure}</ErrorText>
      {state.kind === 'blocked' && <Hint>{state.reason}</Hint>}
      {state.kind === 'pending' && task.page_pending && (
        <>
          <Notice title={say('反映結果が未確認です', 'The publishing outcome is not confirmed')}>
            {say(
              `「${task.page_pending.target}」で資料版 ${task.page_pending.edition} を確認してください。再送はしません。`,
              `Check “${task.page_pending.target}” for ${editionMark(task.page_pending.edition)}. Nothing is sent again.`,
            )}
          </Notice>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onReconcile}>
              <RefreshCw aria-hidden="true" />
              {say('結果を照合', 'Verify outcome')}
            </Button>
            <Button variant="ghost" onClick={onRelease}>
              {say('未反映の保留を解除', 'Release unpublished hold')}
            </Button>
          </div>
        </>
      )}
      {state.kind === 'ready' && (
        <>
          <Hint>
            {say(
              '公開先と本文を確認してから反映します。根拠や内部向けの補足は送信しません。',
              'You review the destination and the text before publishing. Evidence and internal notes are not sent.',
            )}
          </Hint>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 sm:w-64">
              <Field label={say('公開先', 'Destination')}>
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
              {operation.busy
                ? say('確認しています…', 'Checking…')
                : say('反映内容を確認', 'Review before publishing')}
            </Button>
          </div>
          <ErrorText>{operation.error}</ErrorText>
        </>
      )}
    </Section>
  );
}

const actionNames: Record<PagePreview['action'], Text> = {
  create: text('子ページを作成する', 'Create child page'),
  update: text('ページを更新する', 'Update page'),
  verify: text('本文を照合する', 'Verify text'),
};

const providerNames: Record<PagePreview['provider'], string> = {
  confluence: 'Confluence',
  notion: 'Notion',
};

const confirmedPublish = text('反映済みの本文を確認しました', 'Confirmed the published text');
const unconfirmedPublish = text(
  '反映結果を確認できません。再送せず、最新の状態と履歴を確認してください。',
  'The publishing outcome could not be confirmed. Do not send it again; check the latest status and history.',
);

/** 反映の失敗。cause は画面に残す案内、notice は短い知らせに使う。どちらも、出した後の言語の切り替えに従う。 */
export function publishFailure(error: unknown): { cause: unknown; notice: Text | string } {
  if (isUncertain(error)) {
    const cause = new NoticeError(() => read(unconfirmedPublish), { cause: error });
    return { cause, notice: unconfirmedPublish };
  }
  return { cause: error, notice: (error instanceof ApiError && error.text) || messageOf(error) };
}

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
  notify: (message: Text | string) => void;
  refresh: () => void;
  onFailure: (failure: Failure | null) => void;
  onClose: () => void;
}) {
  const operation = useOperation();
  const submit = () =>
    void operation.run(async () => {
      onFailure(null);
      try {
        await publishPage(api, task.id, preview);
        notify(confirmedPublish);
      } catch (error) {
        if (isUnauthorized(error)) throw error;
        // 成否が分からない書き込みを押し直せないよう、確認画面ごと閉じて状態を取り直す。
        const { cause, notice } = publishFailure(error);
        onFailure({ cause });
        notify(notice);
      }
      onClose();
      refresh();
    });
  // 知らない公開先を、知っている名前で示さない。
  const provider = lookup(providerNames, preview.provider) ?? preview.provider;
  const rows: [string, string][] = [
    [
      say('公開先', 'Destination'),
      `${preview.target} · ${provider}${preview.mock ? say('（模擬 API）', ' (mock API)') : ''}`,
    ],
    [say('接続先', 'Connection'), preview.origin],
  ];
  if (preview.space) rows.push([say('スペース', 'Space'), preview.space]);
  rows.push([say('親ページ', 'Parent page'), preview.parent]);
  if (preview.previous) {
    const { id, version } = preview.previous;
    rows.push([
      say('反映先', 'Page to update'),
      say(`${id} · 前回の版 ${version}`, `${id} · Previous version ${version}`),
    ]);
  }
  return (
    <FormDialog
      wide
      title={say('公開先と本文の確認', 'Review destination and text')}
      submit={read(lookup(actionNames, preview.action) ?? text('反映する', 'Publish'))}
      operation={operation}
      blocked={
        preview.revision === task.revision
          ? ''
          : say(
              '成果が変わりました。閉じて、もう一度反映内容を確認してください。',
              'The result has changed. Close this and review it again before publishing.',
            )
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <Facts rows={rows} />
      {preview.internal && (
        <Notice title={say('点検資料は伏せています。', 'Inspection material is withheld.')}>
          {say(
            '依頼文やリポジトリの内部情報が本文に含まれていないか確認してください。',
            'Check that the text contains no internal information from the request or the repository.',
          )}
        </Notice>
      )}
      <Prose>
        {preview.action === 'verify'
          ? say(
              '前回と同じ本文です。ページは変更しません。',
              'The text is the same as last time. The page is not changed.',
            )
          : say(
              'この題名と本文を送信します。根拠と内部向けの補足は含みません。',
              'This title and text will be sent. Evidence and internal notes are not included.',
            )}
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
  notify: (message: Text | string) => void;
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
      notify(confirmedPublish);
      onDone();
      onClose();
      refresh();
    });
  return (
    <FormDialog
      title={say('反映結果の照合', 'Verify publishing outcome')}
      submit={say('読み取って照合', 'Read and verify')}
      operation={operation}
      blocked={
        pending
          ? ''
          : say(
              '照合の状態が変わりました。閉じて、最新の内容を確認してください。',
              'The verification status has changed. Close this and check the latest information.',
            )
      }
      onSubmit={submit}
      onClose={onClose}
    >
      {opened && (
        <Prose>
          {say(
            `「${opened.target}」で資料版 ${opened.edition} と本文を照合します。ページは変更しません。`,
            `Checks “${opened.target}” for ${editionMark(opened.edition)} and compares the text. The page is not changed.`,
          )}
        </Prose>
      )}
      {pending?.id ? (
        <Hint>
          {say('ページ ID：', 'Page ID: ')}
          {pending.id}
        </Hint>
      ) : (
        <Field label={say('新しく作成されたページの ID', 'ID of the newly created page')}>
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
        {say(
          `「${pending.target}」への資料版 ${pending.edition} が未反映のときだけ解除します。反映済みなら「結果を照合」を使ってください。`,
          `Release the hold only if ${editionMark(pending.edition)} has not been published to “${pending.target}”. If it has been published, use “Verify outcome”.`,
        )}
      </Prose>
      <Confirmation checked={stopped} onChange={onStopped}>
        {say(
          '反映を始めた画面・CLI・サービスで、この反映の処理が動いていないことを確認しました',
          'I confirmed that this publishing operation is not running in the screen, CLI, or service that started it',
        )}
      </Confirmation>
      <Confirmation checked={absent} onChange={onAbsent}>
        {say(
          '閲覧を制限されたページも見られる人が、公開先、改名・移動先、変更履歴、ゴミ箱を資料版で探し、どこにもないことを確認しました',
          `Someone who can also see restricted pages searched the destination, renamed or moved pages, the change history, and the trash for “資料版 ${pending.edition}” and confirmed that it is nowhere`,
        )}
      </Confirmation>
      <Hint>
        {say(
          '自動の確認では、改名・移動・編集されたページや、閲覧を制限されたページを見落とすことがあります。分からないことがあれば解除せず、保留を続けてください。',
          'The automatic check can miss pages that were renamed, moved, or edited, and pages with restricted access. If anything is unclear, do not release the hold.',
        )}
      </Hint>
      <Hint>
        {say(
          '確認のために公開先の権限を広げず、見られる人に依頼してください。解除しても再送はしません。確認したことは履歴に残ります。',
          'Do not widen access to the destination for this check; ask someone who can already see it. Releasing the hold does not send anything again. Your confirmations are kept in the history.',
        )}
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
  notify: (message: Text | string) => void;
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
      notify(text('保留を解除しました。再送はしていません', 'The hold was released. Nothing was sent again'));
      onDone();
      onClose();
      refresh();
    });
  return (
    <FormDialog
      title={say('未反映の保留を解除', 'Release unpublished hold')}
      submit={say('保留を解除', 'Release hold')}
      operation={operation}
      blocked={
        pending
          ? ''
          : say(
              '保留の状態が変わりました。閉じて、最新の内容を確認してください。',
              'The hold has changed. Close this and check the latest information.',
            )
      }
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
