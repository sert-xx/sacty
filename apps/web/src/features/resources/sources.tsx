'use client';

import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Api } from '@/lib/api';
import { lookup } from '@/lib/lookup';
import type { Catalog, Detail, Output, QuoteChange, SourceChange, SourceOutline } from '@/lib/types';
import {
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

const statusNotes: Record<SourceChange['status'], string> = {
  compared: '',
  withdrawn: '新版の引き継ぎは停止中です。',
  unavailable: '新版の記録を照合できません。',
  internal: '内部資料の本文は省略しています。元の依頼で確認してください。',
};

function quotePosition(quote: QuoteChange): string {
  switch (quote.position) {
    case 'same':
      return '同じ行にあります';
    case 'moved':
      return `${quote.new_line} 行目へ移動`;
    case 'ambiguous':
      return '複数の行に該当します';
    case 'missing':
      return '新版では見つかりません';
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
          {outline.correction && <Prose>補足：{outline.correction}</Prose>}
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
        <RefButton target={quote.used_by} label={`引用した資料 · ${refLabel(quote.used_by)}`} onOpen={onOpen} />
      ) : (
        <Hint>この依頼で引用</Hint>
      )}
      {quote.condition && <Prose>引用時の条件：{quote.condition}</Prose>}
      <blockquote className="border-l-2 pl-3 whitespace-pre-wrap wrap-anywhere">{quote.quote}</blockquote>
      <Hint>
        {quote.line ? `${quote.line} 行目` : '行番号なし'} → {quotePosition(quote)}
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
  const note = lookup(statusNotes, change.status) ?? '新版との比較結果を確認できません。';
  return (
    <article className="space-y-3 border-t pt-3">
      <h3 className="text-sm">
        {change.ancestor ? '間接の出典' : '参照元'} · {refLabel(change.ref)}
      </h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Outline label="使用した版" target={change.ref} outline={change.before} onOpen={onOpen} />
        {change.status !== 'unavailable' && (
          <Outline label="新版" target={change.latest} outline={change.after} onOpen={onOpen} />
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
        <Hint>この版への引用記録はありません。原文を見比べてください。</Hint>
      )}
      {from.includes(change.latest) && <Hint>新版も直接選択済みです。</Hint>}
      {refs && reusable && (
        <div className="space-y-2">
          {change.ancestor && <Hint>ほかの資料の出典は固定したまま、新版を直接の参照に加えます。</Hint>}
          <Button variant="outline" size="sm" onClick={() => onNew(refs)}>
            <Plus aria-hidden="true" />
            {change.ancestor ? '新版も追加して別の依頼' : '新版で別の依頼を作る'}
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
    <Section title="参照元" note={`${from.length} 件`}>
      {detail.source_warning && <Notice title="参照元を要確認">{detail.source_warning}</Notice>}
      <ul className="space-y-2">
        {from.map((ref, index) => (
          <li key={ref}>
            <RefButton target={ref} label={`@${index + 1} · ${refLabel(ref)}`} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      {!detail.source_warning && changes.length > 0 && (
        <Fold summary={`参照資料に新版があります · ${changes.length} 件`}>
          <Hint>使用した版と判断はそのままです。引用位置だけでは影響の有無は分かりません。</Hint>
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
    <Section title="成果の引き継ぎ" note={outputs[0]?.withdrawn ? '停止中' : undefined}>
      <Hint>別の依頼に使った版は固定され、後から訂正しても変わりません。</Hint>
      {locked && <Hint>外部への反映が確定するまで、引き継ぎの設定は変更できません。</Hint>}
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
                  {output.withdrawn && ' · 引き継ぎ停止中'}
                </Hint>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
                {canReuse(output, detail, catalog) && (
                  <TextButton onClick={() => onNew([output.ref])}>
                    {output.kind === 'trial' ? 'この試作から依頼' : 'この成果から依頼'}
                  </TextButton>
                )}
                {!locked &&
                  (hold ? (
                    <TextButton onClick={() => onRecord(hold)}>停止の理由を見る</TextButton>
                  ) : (
                    <TextButton onClick={() => onShare(output)}>
                      {output.withdrawn ? '引き継ぎを再開' : '引き継ぎを停止'}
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
  notify: (message: string) => void;
  refresh: () => void;
  onClose: () => void;
}) {
  const operation = useOperation();
  const resume = Boolean(output.withdrawn);
  const label = resume ? '引き継ぎを再開' : '引き継ぎを停止';
  const submit = () =>
    void operation.run(async () => {
      try {
        await changeSharing(api, output.ref, { revision, mode: resume ? 'resume' : 'stop' });
      } catch (error) {
        if (isConflict(error)) refresh();
        throw error;
      }
      notify(resume ? '引き継ぎを再開しました' : 'この版の引き継ぎを停止しました');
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
        revision === currentRevision ? '' : '依頼の状態が更新されました。閉じて、最新の内容を確認してください。'
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <Prose>{output.title}</Prose>
      <Hint>成果の版：r{splitRef(output.ref).revision}</Hint>
      <Prose>
        {resume
          ? 'この版を再び後続の依頼に使えます。停止中の依頼は個別に再試行してください。'
          : 'この版を使う依頼では、派生した成果も含めて次の送信と新たな公開を止めます。送信済みの内容や元の履歴は残ります。'}
      </Prose>
      {output.kind === 'trial' && (
        <Hint>この依頼の、条件と差分が同じほかの試作も一緒に{resume ? '再開' : '停止'}します。</Hint>
      )}
    </FormDialog>
  );
}
