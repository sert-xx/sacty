import { FlaskConical, Folder, User } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { say } from '@/lib/locale';
import { creatorLabel, issueAuthorLabel, stamp } from './model';
import { GitHubLink, StatusText } from './parts';
import { viewStatus } from './pull-notice';
import type { DetailView } from './types';

/**
 * 何の依頼が、今どうなっているか。題名、状況、管理の情報の順に目立たせる。
 * 実行の条件は、本文の後の「進み方と実行条件」にまとめる。
 */
export function Header({ view }: { view: DetailView }) {
  const { task: t } = view;
  const status = viewStatus(view);
  const author = issueAuthorLabel(t);
  const updated = stamp(t.updated);
  return (
    // 狭い幅では、状況と管理の情報を同じ行に続けて並べ、今決めることを早く見せる。
    <header className="flex flex-wrap items-center gap-x-3 gap-y-0.5 @md:items-start @md:gap-x-6 @md:gap-y-2">
      <h1 className="min-w-0 basis-full text-base leading-6 font-semibold text-foreground [overflow-wrap:anywhere] @md:flex-1 @md:basis-72 @md:text-xl @md:leading-8">
        {t.input.title}
      </h1>
      <span className="@md:pt-1">
        <StatusText tone={status.tone}>{status.label}</StatusText>
      </span>
      <div className="contents text-xs text-muted-foreground [overflow-wrap:anywhere] @md:flex @md:basis-full @md:flex-wrap @md:items-center @md:gap-x-5 @md:gap-y-1.5 @md:text-sm">
        <span className="@md:order-last @md:ml-auto">{say(`更新 ${updated}`, `Updated ${updated}`)}</span>
        <span className="inline-flex items-center gap-1 @md:gap-1.5">
          <Folder aria-hidden="true" className="size-3.5 shrink-0 @md:size-4" />
          {t.input.project}
        </span>
        {t.input.issue ? <GitHubLink url={t.issue_url} label={`Issue #${t.input.issue}`} /> : null}
        {t.demo && (
          <Badge
            variant="outline"
            title={say('実装・レビューにはデモ応答を使用', 'Implementation and review use demo responses')}
          >
            <FlaskConical aria-hidden="true" />
            {say('デモ', 'Demo')}
          </Badge>
        )}
        <span className="inline-flex items-center gap-1.5">
          <User aria-hidden="true" className="hidden size-4 shrink-0 @md:block" />
          <span className="min-w-0">
            {creatorLabel(t.created_by)}
            {/* 更新と紛れるので、狭い幅では省く。登録した時刻は、履歴の「依頼を登録」で読める。 */}
            <span className="hidden @md:inline"> · {stamp(t.created)}</span>
          </span>
        </span>
        {author && (
          <span className="inline-flex items-center gap-1.5">
            <User aria-hidden="true" className="hidden size-4 shrink-0 @md:block" />
            {author}
          </span>
        )}
      </div>
    </header>
  );
}
