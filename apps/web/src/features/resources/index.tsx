'use client';

import { useRef, useState } from 'react';
import type { Api } from '@/lib/api';
import { say, type Text, text } from '@/lib/locale';
import type { Catalog, Detail, Output, PagePreview } from '@/lib/types';
import { ArtifactDialog } from './artifact';
import { KnowledgeSection, ProposalDialog } from './knowledge';
import { draftKey, emptyDraft, type Failure, failureText, hasRelations } from './model';
import { PagesSection, PublishDialog, ReconcileDialog, ReleaseDialog } from './pages';
import { Hint } from './parts';
import { RecordsSection, useRecords } from './records';
import { OutputsSection, SharingDialog, SourcesSection } from './sources';
import type { ProposalDraft, ProposalSource } from './types';

export interface TaskResourcesProps {
  api: Api;
  detail: Detail;
  catalog: Catalog;
  notify: (message: Text | string) => void;
  refresh: () => void;
  select: (id: string) => void;
  onNew: (refs?: string[], mode?: 'plan') => void;
}

type Open =
  | { kind: 'artifact'; ref: string }
  | { kind: 'sharing'; output: Output; revision: number }
  | { kind: 'publish'; preview: PagePreview }
  | { kind: 'reconcile' }
  | { kind: 'release' }
  | { kind: 'propose'; source: ProposalSource };

/** ダイアログは節の外に置く。再取得で節が消えても、入力中の内容を失わない。 */
export function TaskResources({ api, detail, catalog, notify, refresh, select, onNew }: TaskResourcesProps) {
  const { task } = detail;
  const [open, setOpen] = useState<Open | null>(null);
  const [pageFailure, setPageFailure] = useState<Failure | null>(null);
  const records = useRecords(api, task.id);
  const anchor = useRef<HTMLDivElement>(null);
  const drafts = useRef(new Map<string, ProposalDraft>());

  const close = () => setOpen(null);
  const openArtifact = (ref: string) => setOpen({ kind: 'artifact', ref });
  const openRecord = (owner: string, ref: string) => {
    anchor.current?.focus();
    void records.open(owner, ref);
  };
  const propose = (source: ProposalSource) => setOpen({ kind: 'propose', source });

  return (
    <div className="min-w-0">
      {!hasRelations(detail) && (
        <div className="pb-6">
          <Hint>
            {say(
              '参照した資料や、ほかの依頼に渡せる成果はまだありません。',
              'There are no sources or results to share with other tasks yet.',
            )}
          </Hint>
        </div>
      )}
      <SourcesSection detail={detail} catalog={catalog} onOpen={openArtifact} onNew={onNew} />
      <OutputsSection
        detail={detail}
        catalog={catalog}
        onOpen={openArtifact}
        onNew={onNew}
        onShare={(output) => setOpen({ kind: 'sharing', output, revision: task.revision })}
        onRecord={(ref) => openRecord(task.id, ref)}
      />
      <PagesSection
        api={api}
        detail={detail}
        catalog={catalog}
        failure={failureText(pageFailure)}
        refresh={refresh}
        onPreview={(preview) => {
          setPageFailure(null);
          // 応答を待つ間に開いた別の確認を、後から届いた内容で置き換えない。
          setOpen((current) => current ?? { kind: 'publish', preview });
        }}
        onReconcile={() => setOpen({ kind: 'reconcile' })}
        onRelease={() => setOpen({ kind: 'release' })}
      />
      <KnowledgeSection detail={detail} catalog={catalog} onRecord={openRecord} onPropose={propose} />
      <RecordsSection
        api={api}
        task={task}
        manage={catalog.manage}
        records={records}
        recipients={catalog.recipients}
        anchor={anchor}
        notify={notify}
        refresh={refresh}
        select={select}
        onPropose={propose}
      />

      {open?.kind === 'artifact' && (
        <ArtifactDialog api={api} initial={open.ref} current={task.id} select={select} onClose={close} />
      )}
      {open?.kind === 'sharing' && (
        <SharingDialog
          api={api}
          output={open.output}
          revision={open.revision}
          currentRevision={task.revision}
          notify={notify}
          refresh={refresh}
          onClose={close}
        />
      )}
      {open?.kind === 'publish' && (
        <PublishDialog
          api={api}
          task={task}
          preview={open.preview}
          notify={notify}
          refresh={refresh}
          onFailure={setPageFailure}
          onClose={close}
        />
      )}
      {open?.kind === 'reconcile' && (
        <ReconcileDialog
          api={api}
          task={task}
          notify={notify}
          refresh={refresh}
          onDone={() => setPageFailure(null)}
          onClose={close}
        />
      )}
      {open?.kind === 'release' && (
        <ReleaseDialog
          api={api}
          task={task}
          notify={notify}
          refresh={refresh}
          onDone={() => setPageFailure(null)}
          onClose={close}
        />
      )}
      {open?.kind === 'propose' && (
        <ProposalDialog
          api={api}
          source={open.source}
          initialDraft={drafts.current.get(draftKey(open.source)) ?? emptyDraft}
          onDraft={(draft) => drafts.current.set(draftKey(open.source), draft)}
          onCreated={() => {
            drafts.current.delete(draftKey(open.source));
            refresh();
            // 作成で依頼の版が進む。表示中の原文に続けて追記できるよう取り直す。
            void records.reload();
          }}
          onClose={(created) => {
            close();
            if (created) notify(text('提案先を記録しました。', 'The proposal location has been recorded.'));
          }}
        />
      )}
    </div>
  );
}
