'use client';

import { ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Api } from '@/lib/api';
import { CHANGE_NAMES, initiallyOpen, type LineKind, MAX_LINES, type PatchFile, parsePatch } from './diff';
import { useLoad } from './load';
import { list, short } from './model';
import { Code, Hint, LoadStatus, Section } from './parts';
import type { TaskView } from './types';

const ROWS: Readonly<Record<LineKind, string>> = {
  add: 'bg-success-subtle text-foreground',
  delete: 'bg-destructive-subtle text-foreground',
  context: 'text-foreground',
  hunk: 'bg-info-subtle text-info',
  meta: 'text-muted-foreground',
};

export function DiffStats({ added, deleted }: { added: number; deleted: number }) {
  return (
    <span className="inline-flex shrink-0 gap-2 font-mono text-xs">
      <span className="text-success">
        <span className="sr-only">追加 </span>+{added}
      </span>
      <span className="text-destructive">
        <span className="sr-only">削除 </span>−{deleted}
      </span>
    </span>
  );
}

function FileDiff({ file, open }: { file: PatchFile; open: boolean }) {
  // 開くまで行を描かない。一度開いた後は、閉じても描いた行を保つ。
  const [drawn, setDrawn] = useState(open);
  const number = 'w-12 min-w-12 px-2 text-right align-top text-muted-foreground select-none';
  return (
    <details
      open={open}
      onToggle={(event) => {
        if (event.currentTarget.open) setDrawn(true);
      }}
      className="overflow-hidden rounded-md border border-border"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 bg-muted/50 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform [details[open]>summary>&]:rotate-90"
        />
        <span className="min-w-0 flex-1">
          <Code>{file.previous ? `${file.previous} → ${file.path}` : file.path}</Code>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{CHANGE_NAMES[file.change]}</span>
        <DiffStats added={file.added} deleted={file.deleted} />
      </summary>
      {drawn && (
        <section
          // キーボードだけでも、長い行を横にスクロールして読めるようにする。
          tabIndex={0}
          aria-label={`${file.path} の差分`}
          className="overflow-x-auto border-t border-border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <table className="w-full border-collapse font-mono text-xs leading-5">
            <thead className="sr-only">
              <tr>
                <th scope="col">変更前の行</th>
                <th scope="col">変更後の行</th>
                <th scope="col">内容</th>
              </tr>
            </thead>
            <tbody>
              {file.lines.map((line, index) => (
                // 行は並べ替えも挿入もしない。版が変われば親が全体を作り直す。
                <tr key={index} data-line={line.kind} className={ROWS[line.kind]}>
                  <td className={number}>{line.before}</td>
                  <td className={number}>{line.after}</td>
                  <td className="py-px pr-6 pl-2 whitespace-pre">{line.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {file.omitted > 0 && (
            <p className="border-t border-border px-3 py-2 text-sm text-muted-foreground">
              先頭 {MAX_LINES.toLocaleString()} 行を表示し、残り {file.omitted.toLocaleString()}{' '}
              行を省きました。全文はパッチを保存して確認してください。
            </p>
          )}
        </section>
      )}
    </details>
  );
}

export function PatchFiles({ patch, paths }: { patch: string; paths?: readonly string[] }) {
  const files = useMemo(() => parsePatch(patch, paths), [patch, paths]);
  const open = initiallyOpen(files);
  if (!files.length) return <Hint>表示できる差分はありません。</Hint>;
  return (
    <div className="space-y-3">
      {files.map((file, index) => (
        <FileDiff key={`${index}:${file.path}`} file={file} open={open[index] ?? false} />
      ))}
    </div>
  );
}

export function DiffPanel({ api, task, refresh }: { api: Api; task: TaskView; refresh: () => void }) {
  const candidate = task.candidate;
  const digest = candidate?.digest ?? '';
  const { data, error, loading, retry } = useLoad(candidate ? `${task.id}:${digest}` : null, (signal) =>
    api.text(`/api/tasks/${encodeURIComponent(task.id)}/diff?digest=${encodeURIComponent(digest)}`, { signal }),
  );
  if (!candidate) return <Hint>変更はまだ作成されていません。</Hint>;
  const paths = list(candidate.paths);
  return (
    <Section
      title={`${paths.length} ファイルの変更`}
      aside={
        <span className="flex items-center gap-3 text-sm text-muted-foreground">
          <DiffStats added={candidate.added} deleted={candidate.deleted} />
          <span>
            差分 <Code>{short(digest)}</Code>
          </span>
        </span>
      }
    >
      <LoadStatus
        loading={loading}
        error={error}
        // 別の画面で版が進んでいると同じ digest では読めないため、詳細も取り直す。
        retry={() => {
          refresh();
          retry();
        }}
        label="差分"
      />
      {data !== undefined && <PatchFiles key={digest} patch={data} paths={paths} />}
    </Section>
  );
}
