'use client';

import { pullEntry } from '@/features/actions/available';
import { githubLink, short } from './model';
import { Callout, Code, Facts, Fold, GitHubLink, Prose } from './parts';
import type { PullNotice } from './pull-notice';
import type { DetailView, TaskView } from './types';

/** PR の番号。開いてよいと確かめた PR の URL からだけ読み、ほかの文からは推測しない。 */
export function pullNumber(url: string | undefined): string | null {
  return /\/pull\/([0-9]+)$/.exec(githubLink(url) ?? '')?.[1] ?? null;
}

/** どの PR の、どの版についての案内か。更新の途中では、PR に残っている前の版だと分かるように示す。 */
function PullIdentity({ task: t }: { task: TaskView }) {
  const number = pullNumber(t.published_url);
  if (!number) return null;
  const head = t.pr_head ?? t.pr_previous;
  return (
    <p className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-sm text-muted-foreground">
      <span className="text-base font-semibold text-foreground">PR #{number}</span>
      {head && (
        <span>
          {t.pr_head ? '発行した版' : '前に発行した版'} <Code>{short(head)}</Code>
        </span>
      )}
      {t.github && <span className="[overflow-wrap:anywhere]">{t.github}</span>}
    </p>
  );
}

export function PullDetails({ pull }: { pull: PullNotice }) {
  return (
    <Fold summary={pull.more ? '続け方と対象の版' : '承認先と対象の版'}>
      {pull.more && <Prose>{pull.more}</Prose>}
      <Facts rows={pull.facts} />
    </Fold>
  );
}

/** 対象の PR と、今決めること。replied なら、続け方は指摘と返答の後に置くので、ここには出さない。 */
export function PullLead({ view, pull, replied }: { view: DetailView; pull: PullNotice; replied: boolean }) {
  const url = view.task.published_url;
  // 操作の欄に同じリンクがある間は、ここに重ねない。開けない URL は、開けないことをここで伝える。
  const linked = pullEntry(view) !== null && githubLink(url) !== null;
  return (
    <>
      <PullIdentity task={view.task} />
      <Callout tone={pull.tone} title={pull.title}>
        <Prose>{pull.body}</Prose>
        {url && !linked && <GitHubLink url={url} label="PR を開く" />}
        {!replied && <PullDetails pull={pull} />}
      </Callout>
    </>
  );
}
