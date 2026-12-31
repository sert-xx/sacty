'use client';

import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { amount } from '@/features/actions/labels';
import { canReuse, pageState } from '@/features/resources/model';
import { say } from '@/lib/locale';
import type { Catalog, OutputKind } from '@/lib/types';
import { editionOf, list, outputRows } from './model';
import { ArtifactButton, Callout, Hint, Prose, Section, StatusText, TextButton, useNavigation } from './parts';
import type { ArtifactView, DetailView, OutputView } from './types';

// 版の比較と新版での依頼は「関連情報」が受け持つ。ここでは判断の前に気付けるようにする。
export function SourceNotice({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const changes = list(view.source_changes).length;
  if (view.source_warning)
    return (
      <Callout tone="attention" title={say('参照元を要確認', 'Sources need checking')}>
        <Prose>{view.source_warning}</Prose>
        <TextButton onClick={() => openTab('resources')}>
          {say('関連情報で参照元を確認する', 'Check the sources under “Related information”')}
        </TextButton>
      </Callout>
    );
  if (!changes) return null;
  return (
    <Callout
      tone="active"
      title={say(
        `参照資料に新版があります · ${changes} 件`,
        `Newer versions available · ${amount(changes, 'source')}`,
      )}
    >
      <Prose>
        {say('使用した版と判断はそのままです。', 'The version used and the decisions are unchanged.')}
      </Prose>
      <TextButton onClick={() => openTab('resources')}>
        {say('関連情報で使用した版と見比べる', 'Compare with the version used under “Related information”')}
      </TextButton>
    </Callout>
  );
}

const DEVELOPABLE: readonly OutputKind[] = ['research', 'epic', 'research-epic', 'inspect'];

/** 開発に進む入口を出せるか。資料だけのプロジェクトと、知識を整理する依頼の成果からは、開発を始められない。 */
export function canDevelop(output: OutputView, view: DetailView, catalog: Catalog): boolean {
  const { notes_only: notes, study } = view.task;
  return !notes && !study && DEVELOPABLE.includes(output.kind) && canReuse(output, view, catalog);
}

const sharingSettings = (): string => say('引き継ぎの設定', 'Sharing settings');

function SharingStopped() {
  return <StatusText tone="hold">{say('引き継ぎ停止中', 'Sharing stopped')}</StatusText>;
}

/** 届いた成果の種類と版、次の使い道。本文を押し下げないよう、1 行に収める。 */
export function ResultBar({
  view,
  artifact,
  catalog,
  onNew,
}: {
  view: DetailView;
  artifact: ArtifactView;
  catalog: Catalog;
  onNew: (refs?: string[], mode?: 'plan') => void;
}) {
  const { openTab } = useNavigation();
  const row = outputRows(view.task).find(({ output }) => output.ref === artifact.ref);
  if (!row) return null;
  const { kind, output } = row;
  const develops = canDevelop(output, view, catalog);
  return (
    <div className="mb-6 border-b border-border pb-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-medium">
          {kind} · r{editionOf(output.ref)}
        </span>
        {output.withdrawn && <SharingStopped />}
        <TextButton onClick={() => openTab('resources')}>{sharingSettings()}</TextButton>
        {develops && (
          <Button
            variant="outline"
            size="sm"
            className="sm:ml-auto"
            onClick={() => onNew([output.ref], 'plan')}
          >
            <Plus aria-hidden="true" />
            {say('開発の依頼を用意', 'Prepare development task')}
          </Button>
        )}
      </div>
      {develops && (
        <Hint>
          {say(
            '「開発の依頼を用意」は、この版を参照した新しい依頼を開きます。送信するまで何も始まりません。',
            '“Prepare development task” opens a new task that references this version. Nothing starts until you submit it.',
          )}
        </Hint>
      )}
    </div>
  );
}

/** 下書きの次の行き先。反映できないときは、その理由を先に示す。 */
export function PageRoute({ view, catalog }: { view: DetailView; catalog: Catalog }) {
  const { openTab } = useNavigation();
  const state = pageState(view, catalog);
  return (
    <Section title={say('ページへの反映', 'Page publication')}>
      {state.kind === 'blocked' && <Prose>{state.reason}</Prose>}
      <TextButton onClick={() => openTab('resources')}>
        {say(
          '関連情報で公開先と反映結果を確認する',
          'Check the destination and publication result under “Related information”',
        )}
      </TextButton>
    </Section>
  );
}

// 本文に出している版は並べず、取り違えずに開けるよう、ほかの版には新旧を添える。
export function Outputs({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const { artifact } = view;
  const rows = outputRows(view.task).filter(({ output }) => output.ref !== artifact?.ref);
  if (!rows.length) return null;
  return (
    <Section
      title={artifact ? say('ほかの版の成果', 'Results from other versions') : say('成果物', 'Results')}
      count={rows.length}
      aside={!artifact && <TextButton onClick={() => openTab('resources')}>{sharingSettings()}</TextButton>}
    >
      <ul>
        {rows.map(({ output, kind, latest }) => (
          <li
            key={output.ref}
            className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border py-2.5 text-sm last:border-b-0"
          >
            <span className="w-28 shrink-0 text-muted-foreground">
              r{editionOf(output.ref)} · {latest ? say('最新', 'Latest') : say('以前の版', 'Earlier')}
            </span>
            <span className="min-w-0 flex-1 basis-56">
              <ArtifactButton target={output.ref} label={`${kind}${say('　', ': ')}${output.title}`} />
            </span>
            {output.withdrawn && <SharingStopped />}
          </li>
        ))}
      </ul>
    </Section>
  );
}
