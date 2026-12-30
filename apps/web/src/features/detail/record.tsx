'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Api } from '@/lib/api';
import { PatchFiles } from './diff-view';
import { NOTE_MODES, nameOf } from './labels';
import { useLoad } from './load';
import { type Fact, list } from './model';
import { Bullets, Facts, Fold, Hint, LoadStatus, Log, Prose, Subheading } from './parts';
import type { RecordEntryView, RecordView } from './types';

function environmentFacts(record: RecordView, entry: RecordEntryView): Fact[] {
  const rows: Fact[] = [
    ['基準版', record.base],
    ['実行先', [record.backend, record.environment].filter(Boolean).join('　')],
    ['規約', `${record.context}　${record.context_digest}`],
    ['候補', entry.digest ?? ''],
  ];
  if (entry.command) {
    rows.push(['検証', list(entry.command).join(' ')]);
    rows.push(['イメージ', entry.image || 'この記録には未保存']);
  }
  return rows.filter(([, value]) => value);
}

function RecordedDiff({ api, path, target }: { api: Api; path: string; target: string }) {
  const [wanted, setWanted] = useState(false);
  const { data, error, loading, retry } = useLoad(wanted ? `${path}:${target}` : null, (signal) =>
    api.post<RecordView>(path, { ref: target, diff: true }, { signal }),
  );
  return (
    <div>
      <Subheading>当時の差分</Subheading>
      {!wanted && (
        <Button variant="outline" size="sm" onClick={() => setWanted(true)}>
          差分を読み込む
        </Button>
      )}
      <LoadStatus loading={loading} error={error} retry={retry} label="当時の差分" />
      {data && <PatchFiles patch={data.diff ?? ''} />}
    </div>
  );
}

// 判断や検証の記録を当時のまま読む。検索と追記は「関連情報」が受け持つ。
export function RecordDialog({
  api,
  taskId,
  target,
  onClose,
}: {
  api: Api;
  taskId: string;
  target: string | null;
  onClose: () => void;
}) {
  const path = `/api/tasks/${encodeURIComponent(taskId)}/recall`;
  const { data, error, loading, retry } = useLoad(target, (signal) =>
    api.post<RecordView>(path, { ref: target }, { signal }),
  );
  const entry = list(data?.entries)[0];
  const labels = entry
    ? [
        entry.ref,
        entry.past ? '過去の版' : '',
        entry.truncated ? '記録時に一部省略' : '',
        entry.excerpt ? '抜粋' : '',
      ].filter(Boolean)
    : [];
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="pr-8 leading-6">記録の原文</DialogTitle>
        </DialogHeader>
        <div key={target} className="min-w-0 overflow-y-auto pr-1">
          <LoadStatus loading={loading} error={error} retry={retry} label="記録" />
          {data && !entry && <Hint>この記録は見つかりません。</Hint>}
          {data && entry && target && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{labels.join(' · ')}</p>
              <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{entry.title}</h3>
              {entry.exit !== undefined && <Prose>終了コード {entry.exit}</Prose>}
              {entry.command ? (
                <Log label="検証の出力">{entry.text || '（本文なし）'}</Log>
              ) : (
                <Prose>{entry.text || '（本文なし）'}</Prose>
              )}
              {list(entry.notes).length > 0 && (
                <div>
                  <Subheading>当時の判定に対する追記</Subheading>
                  <Facts
                    rows={list(entry.notes).map((note) => [
                      `r${note.revision}　${nameOf(NOTE_MODES, note.mode, '追記')}`,
                      note.reason,
                    ])}
                  />
                </div>
              )}
              {list(entry.criteria).length > 0 && (
                <div>
                  <Subheading>記録時の条件</Subheading>
                  <Bullets items={entry.criteria} ordered />
                </div>
              )}
              <Fold summary="記録時の環境と版">
                <Facts rows={environmentFacts(data, entry)} />
              </Fold>
              {entry.candidate_id && <RecordedDiff api={api} path={path} target={target} />}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
