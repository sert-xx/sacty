'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Api } from '@/lib/api';
import { say } from '@/lib/locale';
import { PatchFiles } from './diff-view';
import { NOTE_MODES, nameOf } from './labels';
import { useLoad } from './load';
import { type Fact, list } from './model';
import { Bullets, Facts, Fold, Hint, LoadStatus, Log, Prose, Subheading } from './parts';
import type { RecordEntryView, RecordView } from './types';

function environmentFacts(record: RecordView, entry: RecordEntryView): Fact[] {
  const gap = say('　', ' · ');
  const rows: Fact[] = [
    [say('基準版', 'Base version'), record.base],
    [say('実行先', 'Backend'), [record.backend, record.environment].filter(Boolean).join(gap)],
    [say('規約', 'Rules'), `${record.context}${gap}${record.context_digest}`],
    [say('候補', 'Candidate'), entry.digest ?? ''],
  ];
  if (entry.command) {
    rows.push([say('検証', 'Verification'), list(entry.command).join(' ')]);
    rows.push([say('イメージ', 'Image'), entry.image || say('この記録には未保存', 'Not saved in this record')]);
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
      <Subheading>{say('当時の差分', 'Diff at that time')}</Subheading>
      {!wanted && (
        <Button variant="outline" size="sm" onClick={() => setWanted(true)}>
          {say('差分を読み込む', 'Load diff')}
        </Button>
      )}
      <LoadStatus
        loading={loading}
        error={error}
        retry={retry}
        label={say('当時の差分', 'diff at that time')}
      />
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
        entry.past ? say('過去の版', 'Earlier version') : '',
        entry.truncated ? say('記録時に一部省略', 'Partly omitted when recorded') : '',
        entry.excerpt ? say('抜粋', 'Excerpt') : '',
      ].filter(Boolean)
    : [];
  const body = entry?.text || say('（本文なし）', '(no text)');
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="pr-8 leading-6">{say('記録の原文', 'Original record')}</DialogTitle>
        </DialogHeader>
        <div key={target} className="min-w-0 overflow-y-auto pr-1">
          <LoadStatus loading={loading} error={error} retry={retry} label={say('記録', 'record')} />
          {data && !entry && <Hint>{say('この記録は見つかりません。', 'This record was not found.')}</Hint>}
          {data && entry && target && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{labels.join(' · ')}</p>
              <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{entry.title}</h3>
              {entry.exit !== undefined && (
                <Prose>{say(`終了コード ${entry.exit}`, `Exit code ${entry.exit}`)}</Prose>
              )}
              {entry.command ? (
                <Log label={say('検証の出力', 'Verification output')}>{body}</Log>
              ) : (
                <Prose>{body}</Prose>
              )}
              {list(entry.notes).length > 0 && (
                <div>
                  <Subheading>{say('当時の判定に対する追記', 'Notes on the original decision')}</Subheading>
                  <Facts
                    rows={list(entry.notes).map((note) => [
                      `r${note.revision}${say('　', ' · ')}${nameOf(NOTE_MODES, note.mode, say('追記', 'Note'))}`,
                      note.reason,
                    ])}
                  />
                </div>
              )}
              {list(entry.criteria).length > 0 && (
                <div>
                  <Subheading>{say('記録時の条件', 'Criteria when recorded')}</Subheading>
                  <Bullets items={entry.criteria} ordered />
                </div>
              )}
              <Fold summary={say('記録時の環境と版', 'Environment and versions when recorded')}>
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
