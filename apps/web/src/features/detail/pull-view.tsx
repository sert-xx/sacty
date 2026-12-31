'use client';

import { Corrections, ReportGroups } from './decision';
import { Findings } from './evidence';
import {
  Bullets,
  Facts,
  Fold,
  GitHubLink,
  Hint,
  Log,
  ProofRow,
  Prose,
  Section,
  StatusText,
  Subheading,
} from './parts';
import { type AdviceRow, MAX_POSTS, type PostRow, pullActivity, type ReviewSummary } from './pull';
import type { DetailView } from './types';

/** 投稿の原文は枠の中だけに出し、画面の説明や、この依頼への指示と見分けられるようにする。 */
function Post({ row }: { row: PostRow }) {
  return (
    <Fold
      summary={
        <span className="flex flex-wrap items-start gap-x-3 gap-y-0.5">
          <StatusText tone={row.tone}>{row.label}</StatusText>
          <span className="font-medium">{row.title}</span>
          <span className="min-w-0 basis-full text-muted-foreground">{row.excerpt || row.note}</span>
        </span>
      }
    >
      <Facts rows={[['今回の扱い', row.reason], ...row.facts]} />
      {row.body && <Log label={`${row.title}の原文`}>{row.body}</Log>}
      {row.note && <Hint>{row.note}</Hint>}
      {row.link ? (
        <GitHubLink url={row.link} label="GitHub で原文を開く" />
      ) : (
        <Hint>この PR の投稿だと確認できないため、リンクを表示していません。</Hint>
      )}
    </Fold>
  );
}

function Posts({ rows }: { rows: readonly PostRow[] }) {
  const left = rows.length - MAX_POSTS;
  return (
    <>
      {rows.slice(0, MAX_POSTS).map((row) => (
        <Post key={row.id} row={row} />
      ))}
      {left > 0 && <Hint>新しい順に示しています。残り {left} 件は GitHub で確認してください。</Hint>}
    </>
  );
}

function Advice({ rows }: { rows: readonly AdviceRow[] }) {
  return (
    <>
      <Subheading>観点ごとの助言</Subheading>
      <Hint>総合判断の担当がいないため、採否は決めていません。自動の修正にも使いません。</Hint>
      {rows.map((row) => (
        <div key={row.lens}>
          <ProofRow name={row.name} tone={row.tone} label={row.label}>
            {row.summary}
          </ProofRow>
          <Findings items={row.findings} />
        </div>
      ))}
    </>
  );
}

function ReviewDetails({ review }: { review: ReviewSummary }) {
  const { advice, facts, groups, judgment, posts, repair, verdict } = review;
  return (
    <>
      <Facts rows={facts} />
      {verdict && (
        <ProofRow name={verdict.name} tone={verdict.tone} label={verdict.label}>
          {verdict.text}
        </ProofRow>
      )}
      {judgment && <Corrections judgment={judgment} title="修正候補" />}
      {groups.length > 0 && (
        <>
          <Subheading>観点ごとの報告と採否</Subheading>
          <ReportGroups groups={groups} />
        </>
      )}
      {advice.length > 0 && <Advice rows={advice} />}
      {posts.length > 0 && (
        <>
          <Subheading>レビューで参照した投稿</Subheading>
          <Posts rows={posts} />
        </>
      )}
      {repair && (
        <Fold summary="実装担当に渡す修正の指示">
          <Log label="実装担当に渡す修正の指示">{repair}</Log>
        </Fold>
      )}
    </>
  );
}

function ReviewRow({ name, review }: { name: string; review: ReviewSummary }) {
  return (
    <ProofRow name={name} tone={review.tone} label={review.label}>
      {review.ciChange && <span className="block font-medium">{review.ciChange}</span>}
      {review.summary && <span className="block whitespace-pre-wrap">{review.summary}</span>}
      {review.note && <span className="block text-muted-foreground">{review.note}</span>}
    </ProofRow>
  );
}

/** 発行した PR の状況。GitHub から取り込んだもの、レビューの結果、人が次にできることを分けて示す。 */
export function PullPanel({ view }: { view: DetailView }) {
  const activity = pullActivity(view);
  if (!activity) return null;
  const { excluded, github, next, past, pending, record, review, unsorted } = activity;
  return (
    <Section title="PR の確認状況">
      {record && <Hint>{record}</Hint>}
      {github.map((line) => (
        <ProofRow key={line.name} name={line.name} tone={line.tone} label={line.label}>
          {line.text}
        </ProofRow>
      ))}
      {review ? (
        <ReviewRow name="PR のレビュー" review={review} />
      ) : (
        <ProofRow name="PR のレビュー" tone="idle" label="結果なし">
          今の版のレビュー結果はありません。
        </ProofRow>
      )}
      {next.length > 0 && (
        <>
          <Subheading>次にできること</Subheading>
          <Bullets items={next} />
        </>
      )}
      <div className="mt-4 border-t border-border">
        {review && (
          <Fold open={review.tone === 'attention'} summary="レビューの内訳">
            <ReviewDetails review={review} />
          </Fold>
        )}
        {pending.length > 0 && (
          <Fold open summary={`レビューの内訳にない投稿 · ${pending.length} 件`}>
            <Posts rows={pending} />
          </Fold>
        )}
        {excluded.length > 0 && (
          <Fold summary={`現在はレビュー対象外の投稿 · ${excluded.length} 件`}>
            <Posts rows={excluded} />
          </Fold>
        )}
        {past && (
          <Fold summary={`ほかの版（${past.head}）のレビュー`}>
            <Prose>今の版の結果ではありません。</Prose>
            <ReviewRow name="当時の結果" review={past} />
            <ReviewDetails review={past} />
          </Fold>
        )}
      </div>
      {unsorted && (
        <Hint>投稿ごとの扱いを、このサーバーから受け取れていません。投稿は GitHub で確認してください。</Hint>
      )}
      <Hint>
        投稿と CI は GitHub から取り込んだ外部の情報です。コメントや Approve
        を、この依頼の承認や指示としては扱いません。
      </Hint>
    </Section>
  );
}
