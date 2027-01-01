'use client';

import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Api } from '@/lib/api';
import { read, say, type Text, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { Catalog, Detail, Output, QuoteChange, SourceChange, SourceOutline } from '@/lib/types';
import {
  amount,
  canReuse,
  editionRefs,
  isConflict,
  kindName,
  refLabel,
  sharingLocked,
  sources,
  splitRef,
} from './model';
import {
  Bullets,
  Fold,
  FormDialog,
  Hint,
  Notice,
  Prose,
  RefButton,
  Section,
  TextButton,
  useOperation,
} from './parts';
import { changeSharing } from './requests';

const statusNotes: Record<SourceChange['status'], Text> = {
  compared: text('', ''),
  withdrawn: text('新版の引き継ぎは停止中です。', 'Sharing of the newer version is stopped.'),
  unavailable: text('新版の記録を照合できません。', 'The record of the newer version could not be verified.'),
  internal: text(
    '内部資料の本文は省略しています。元の依頼で確認してください。',
    'The text of internal material is omitted. Check it in the original task.',
  ),
};
const unknownStatus = text(
  '新版との比較結果を確認できません。',
  'The comparison with the newer version could not be confirmed.',
);

function quotePosition(quote: QuoteChange): string {
  switch (quote.position) {
    case 'same':
      return say('同じ行にあります', 'On the same line');
    case 'moved':
      return say(`${quote.new_line} 行目へ移動`, `Moved to line ${quote.new_line}`);
    case 'ambiguous':
      return say('複数の行に該当します', 'Matches more than one line');
    case 'missing':
      return say('新版では見つかりません', 'Not found in the newer version');
  }
}

function Outline({
  label,
  target,
  outline,
  onOpen,
}: {
  label: string;
  target: string;
  outline: SourceOutline | undefined;
  onOpen: (ref: string) => void;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <RefButton target={target} label={`${label} · r${splitRef(target).revision}`} onOpen={onOpen} />
      {outline && (
        <>
          <Hint>{kindName(outline.kind)}</Hint>
          <Prose>{outline.summary}</Prose>
          {outline.correction && (
            <Prose>
              {say('補足：', 'Added input: ')}
              {outline.correction}
            </Prose>
          )}
          {outline.conditions?.length ? <Bullets items={outline.conditions} /> : null}
        </>
      )}
    </div>
  );
}

function Quote({ quote, onOpen }: { quote: QuoteChange; onOpen: (ref: string) => void }) {
  return (
    <li className="space-y-1">
      {quote.used_by ? (
        <RefButton
          target={quote.used_by}
          label={`${say('引用した資料', 'Quoted by')} · ${refLabel(quote.used_by)}`}
          onOpen={onOpen}
        />
      ) : (
        <Hint>{say('この依頼で引用', 'Quoted in this task')}</Hint>
      )}
      {quote.condition && (
        <Prose>
          {say('引用時の条件：', 'Condition when quoted: ')}
          {quote.condition}
        </Prose>
      )}
      <blockquote className="border-l-2 pl-3 whitespace-pre-wrap wrap-anywhere">{quote.quote}</blockquote>
      <Hint>
        {quote.line ? say(`${quote.line} 行目`, `Line ${quote.line}`) : say('行番号なし', 'No line number')} →{' '}
        {quotePosition(quote)}
      </Hint>
    </li>
  );
}

function Edition({
  change,
  from,
  reusable,
  onOpen,
  onNew,
}: {
  change: SourceChange;
  from: string[];
  reusable: boolean;
  onOpen: (ref: string) => void;
  onNew: (refs?: string[]) => void;
}) {
  const refs = editionRefs(from, change);
  const note = read(lookup(statusNotes, change.status) ?? unknownStatus);
  return (
    <article className="space-y-3 border-t pt-3">
      <h3 className="text-sm">
        {change.ancestor ? say('間接の出典', 'Indirect source') : say('参照元', 'Source')} ·{' '}
        {refLabel(change.ref)}
      </h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Outline
          label={say('使用した版', 'Version used')}
          target={change.ref}
          outline={change.before}
          onOpen={onOpen}
        />
        {change.status !== 'unavailable' && (
          <Outline
            label={say('新版', 'Newer version')}
            target={change.latest}
            outline={change.after}
            onOpen={onOpen}
          />
        )}
      </div>
      {note ? (
        <Hint>{note}</Hint>
      ) : change.quotes?.length ? (
        <ul className="space-y-3">
          {change.quotes.map((quote, index) => (
            <Quote key={`${index} ${quote.source}`} quote={quote} onOpen={onOpen} />
          ))}
        </ul>
      ) : (
        <Hint>
          {say(
            'この版への引用記録はありません。原文を見比べてください。',
            'There is no record of quotes from this version. Compare the original texts.',
          )}
        </Hint>
      )}
      {from.includes(change.latest) && (
        <Hint>{say('新版も直接選択済みです。', 'The newer version is also selected directly.')}</Hint>
      )}
      {refs && reusable && (
        <div className="space-y-2">
          {change.ancestor && (
            <Hint>
              {say(
                'ほかの資料の出典は固定したまま、新版を直接の参照に加えます。',
                'The newer version is added as a direct source. The sources of other material stay fixed.',
              )}
            </Hint>
          )}
          <Button variant="outline" size="sm" onClick={() => onNew(refs)}>
            <Plus aria-hidden="true" />
            {change.ancestor
              ? say('新版も追加して別の依頼', 'New task that also uses the newer version')
              : say('新版で別の依頼を作る', 'New task from the newer version')}
          </Button>
        </div>
      )}
    </article>
  );
}

export function SourcesSection({
  detail,
  catalog,
  onOpen,
  onNew,
}: {
  detail: Detail;
  catalog: Catalog;
  onOpen: (ref: string) => void;
  onNew: (refs?: string[]) => void;
}) {
  const from = sources(detail.task);
  if (!from.length) return null;
  const changes = detail.source_changes ?? [];
  return (
    <Section title={say('参照元', 'Sources')} note={say(`${from.length} 件`, `${from.length}`)}>
      {detail.source_warning && (
        <Notice title={say('参照元を要確認', 'Sources need checking')}>{detail.source_warning}</Notice>
      )}
      <ul className="space-y-2">
        {from.map((ref, index) => (
          <li key={ref}>
            <RefButton target={ref} label={`@${index + 1} · ${refLabel(ref)}`} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      {!detail.source_warning && changes.length > 0 && (
        <Fold
          summary={say(
            `参照資料に新版があります · ${changes.length} 件`,
            `Newer versions available · ${amount(changes.length, 'source', 'sources')}`,
          )}
        >
          <Hint>
            {say(
              '使用した版と判断はそのままです。引用位置だけでは影響の有無は分かりません。',
              'The version used and the decisions are unchanged. Quote positions alone do not show whether there is an impact.',
            )}
          </Hint>
          {changes.map((change) => (
            <Edition
              key={change.ref}
              change={change}
              from={from}
              reusable={Boolean(catalog.orchestrator)}
              onOpen={onOpen}
              onNew={onNew}
            />
          ))}
        </Fold>
      )}
    </Section>
  );
}

export function OutputsSection({
  detail,
  catalog,
  onOpen,
  onNew,
  onShare,
  onRecord,
}: {
  detail: Detail;
  catalog: Catalog;
  onOpen: (ref: string) => void;
  onNew: (refs?: string[]) => void;
  onShare: (output: Output) => void;
  onRecord: (ref: string) => void;
}) {
  const { task } = detail;
  const outputs = [...(task.outputs ?? [])].reverse();
  if (!outputs.length) return null;
  const locked = sharingLocked(task);
  return (
    <Section
      title={say('成果の引き継ぎ', 'Result sharing')}
      note={outputs[0]?.withdrawn ? say('停止中', 'Stopped') : undefined}
    >
      <Hint>
        {say(
          '別の依頼に使った版は固定され、後から訂正しても変わりません。',
          'A version used in another task is fixed and does not change if it is corrected later.',
        )}
      </Hint>
      {locked && (
        <Hint>
          {say(
            '外部への反映が確定するまで、引き継ぎの設定は変更できません。',
            'Sharing cannot be changed until the outcome of publishing is settled.',
          )}
        </Hint>
      )}
      <ul className="divide-y">
        {outputs.map((output) => {
          const hold = output.holds?.[0];
          return (
            <li
              key={output.ref}
              className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
            >
              <div className="min-w-0 space-y-0.5">
                <RefButton
                  target={output.ref}
                  label={`r${splitRef(output.ref).revision} · ${output.title}`}
                  onOpen={onOpen}
                />
                <Hint>
                  {kindName(output.kind)}
                  {output.withdrawn && say(' · 引き継ぎ停止中', ' · Sharing stopped')}
                </Hint>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
                {canReuse(output, detail, catalog) && (
                  <TextButton onClick={() => onNew([output.ref])}>
                    {output.kind === 'trial'
                      ? say('この試作から依頼', 'New task from this prototype')
                      : say('この成果から依頼', 'New task from this result')}
                  </TextButton>
                )}
                {!locked &&
                  (hold ? (
                    <TextButton onClick={() => onRecord(hold)}>
                      {say('停止の理由を見る', 'See why it was stopped')}
                    </TextButton>
                  ) : (
                    <TextButton onClick={() => onShare(output)}>
                      {sharingLabel(Boolean(output.withdrawn))}
                    </TextButton>
                  ))}
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const sharingLabel = (resume: boolean): string =>
  resume ? say('引き継ぎを再開', 'Resume sharing') : say('引き継ぎを停止', 'Stop sharing');

/** 確認した版と操作を固定する。開いている間に状態が進んだら、確認からやり直す。 */
export function SharingDialog({
  api,
  output,
  revision,
  currentRevision,
  notify,
  refresh,
  onClose,
}: {
  api: Api;
  output: Output;
  revision: number;
  currentRevision: number;
  notify: (message: Text | string) => void;
  refresh: () => void;
  onClose: () => void;
}) {
  const operation = useOperation();
  const resume = Boolean(output.withdrawn);
  const label = sharingLabel(resume);
  const submit = () =>
    void operation.run(async () => {
      try {
        await changeSharing(api, output.ref, { revision, mode: resume ? 'resume' : 'stop' });
      } catch (error) {
        if (isConflict(error)) refresh();
        throw error;
      }
      notify(
        resume
          ? text('引き継ぎを再開しました', 'Sharing resumed')
          : text('この版の引き継ぎを停止しました', 'Sharing of this version stopped'),
      );
      onClose();
      refresh();
    });
  return (
    <FormDialog
      title={label}
      submit={label}
      danger={!resume}
      operation={operation}
      blocked={
        revision === currentRevision
          ? ''
          : say(
              '依頼の状態が更新されました。閉じて、最新の内容を確認してください。',
              'The task has been updated. Close this and check the latest information.',
            )
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <Prose>{output.title}</Prose>
      <Hint>
        {say('成果の版：', 'Result version: ')}r{splitRef(output.ref).revision}
      </Hint>
      <Prose>
        {resume
          ? say(
              'この版を再び後続の依頼に使えます。停止中の依頼は個別に再試行してください。',
              'This version can be used in later tasks again. Retry each stopped task individually.',
            )
          : say(
              'この版を使う依頼では、派生した成果も含めて次の送信と新たな公開を止めます。送信済みの内容や元の履歴は残ります。',
              'Tasks that use this version, including results derived from it, stop before the next send and any new publishing. Content already sent and the original history remain.',
            )}
      </Prose>
      {output.kind === 'trial' && (
        <Hint>
          {resume
            ? say(
                'この依頼の、条件と差分が同じほかの試作も一緒に再開します。',
                'Other prototypes in this task with the same conditions and diff are resumed together.',
              )
            : say(
                'この依頼の、条件と差分が同じほかの試作も一緒に停止します。',
                'Other prototypes in this task with the same conditions and diff are stopped together.',
              )}
        </Hint>
      )}
    </FormDialog>
  );
}
