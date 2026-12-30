'use client';

import { editionOf, list, outputRows } from './model';
import { ArtifactButton, Callout, Prose, Section, StatusText, TextButton, useNavigation } from './parts';
import type { DetailView } from './types';

// 版の比較と新版での依頼は「関連情報」が受け持つ。ここでは判断の前に気付けるようにする。
export function SourceNotice({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const changes = list(view.source_changes).length;
  if (view.source_warning)
    return (
      <Callout tone="attention" title="参照元を要確認">
        <Prose>{view.source_warning}</Prose>
        <TextButton onClick={() => openTab('resources')}>関連情報で参照元を確認する</TextButton>
      </Callout>
    );
  if (!changes) return null;
  return (
    <Callout tone="active" title={`参照資料に新版があります · ${changes} 件`}>
      <Prose>使用した版と判断はそのままです。</Prose>
      <TextButton onClick={() => openTab('resources')}>関連情報で使用した版と見比べる</TextButton>
    </Callout>
  );
}

// 現在と過去の成果を同じ一覧に置き、版を取り違えずに開けるようにする。
export function Outputs({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const rows = outputRows(view.task);
  if (!rows.length) return null;
  return (
    <Section
      title="成果物"
      count={rows.length}
      aside={<TextButton onClick={() => openTab('resources')}>引き継ぎの設定</TextButton>}
    >
      <ul>
        {rows.map(({ output, kind, latest }) => (
          <li
            key={output.ref}
            className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border py-2.5 text-sm last:border-b-0"
          >
            <span className="w-28 shrink-0 text-muted-foreground">
              r{editionOf(output.ref)} · {latest ? '最新' : '以前の版'}
            </span>
            <span className="min-w-0 flex-1 basis-56">
              <ArtifactButton target={output.ref} label={`${kind}　${output.title}`} />
            </span>
            {output.withdrawn && <StatusText tone="hold">引き継ぎ停止中</StatusText>}
          </li>
        ))}
      </ul>
    </Section>
  );
}
