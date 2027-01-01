'use client';

import type { ReactNode } from 'react';
import { amount, sentences } from '@/features/actions/labels';
import { say } from '@/lib/locale';
import { Corrections, ReportGroups } from './decision';
import { Findings } from './evidence';
import { written } from './model';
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
import {
  type AdviceRow,
  MAX_POSTS,
  type PostRow,
  type ProofLine,
  type PullActivity,
  pullActivity,
  type ReviewSummary,
} from './pull';
import { PullProofSection } from './pull-proof-view';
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
      <Facts rows={[[say('今回の扱い', 'How it was handled'), row.reason], ...row.facts]} />
      {row.body && <Log label={say(`${row.title}の原文`, `Original text: ${row.title}`)}>{row.body}</Log>}
      {row.note && <Hint>{row.note}</Hint>}
      {row.link ? (
        <GitHubLink url={row.link} label={say('GitHub で原文を開く', 'Open the original on GitHub')} />
      ) : (
        <Hint>
          {say(
            'この PR の投稿だと確認できないため、リンクを表示していません。',
            'No link is shown because it could not be confirmed that this was posted on this PR.',
          )}
        </Hint>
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
      {left > 0 && (
        <Hint>
          {say(
            `新しい順に示しています。残り ${left} 件は GitHub で確認してください。`,
            `Newest first. Check ${amount(left, 'more comment')} on GitHub.`,
          )}
        </Hint>
      )}
    </>
  );
}

function Advice({ rows }: { rows: readonly AdviceRow[] }) {
  return (
    <>
      <Subheading>{say('観点ごとの助言', 'Advice by perspective')}</Subheading>
      <Hint>
        {say(
          '総合判断の担当がいないため、採否は決めていません。自動の修正にも使いません。',
          'No agent is assigned to make an overall decision, so nothing here has been accepted or rejected. It is not used for automatic fixes either.',
        )}
      </Hint>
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
  const instructions = say('実装担当に渡す修正の指示', 'Fix instructions for the implementing agent');
  return (
    <>
      <Facts rows={facts} />
      {verdict && (
        <ProofRow name={verdict.name} tone={verdict.tone} label={verdict.label}>
          {verdict.text}
        </ProofRow>
      )}
      {judgment && <Corrections judgment={judgment} title={say('修正候補', 'Proposed fixes')} />}
      {groups.length > 0 && (
        <>
          <Subheading>{say('観点ごとの報告と採否', 'Reports and responses by perspective')}</Subheading>
          <ReportGroups groups={groups} />
        </>
      )}
      {advice.length > 0 && <Advice rows={advice} />}
      {posts.length > 0 && (
        <>
          <Subheading>{say('レビューで参照した投稿', 'Comments used in the review')}</Subheading>
          <Posts rows={posts} />
        </>
      )}
      {repair && (
        <Fold summary={instructions}>
          <Log label={instructions}>{repair}</Log>
        </Fold>
      )}
    </>
  );
}

/** ほかの版のレビュー。今の結果と並べず、開いて読む。 */
function PastReview({ review }: { review: ReviewSummary }) {
  return (
    <Fold summary={say(`ほかの版（${review.head}）のレビュー`, `Review of another version (${review.head})`)}>
      <Prose>{say('今の版の結果ではありません。', 'This is not a result for the current version.')}</Prose>
      <ProofRow name={say('当時の結果', 'Result at that time')} tone={review.tone} label={review.label}>
        {review.ciChange && <span className="block font-medium">{review.ciChange}</span>}
        {review.summary && <span className="block whitespace-pre-wrap">{review.summary}</span>}
        {review.note && <span className="block text-muted-foreground">{review.note}</span>}
      </ProofRow>
      <ReviewDetails review={review} />
    </Fold>
  );
}

/**
 * PR で承認する依頼の、確認の要点、変更、発行する版の根拠、レビューと投稿の詳細。
 * children は、人の指摘と変更の報告。根拠より先に読めるよう、要点のすぐ後に置く。
 * replied なら、指摘への返答を早く読めるよう、要点より前に置く。
 */
export function PullPanel({
  view,
  replied = false,
  children,
}: {
  view: DetailView;
  replied?: boolean;
  children?: ReactNode;
}) {
  const activity = pullActivity(view);
  return (
    <>
      {replied && children}
      {activity && <PullStatus activity={activity} />}
      {!replied && children}
      <PullProofSection view={view} />
      {activity && <PullRecords activity={activity} />}
    </>
  );
}

/** 発行した版の自動レビュー。GitHub で人が行うレビューと、英語でも見分けられる名前にする。 */
function reviewLine(review: ReviewSummary | null): ProofLine {
  const name = say('PR のレビュー', 'Automated PR review');
  if (!review)
    return {
      name,
      tone: 'idle',
      label: say('結果なし', 'No result'),
      text: say('今の版のレビュー結果はありません。', 'There is no review result for the current version.'),
    };
  const { label, note, tone } = review;
  return { name, tone, label, text: tone === 'good' ? '' : note };
}

/**
 * 取り込んだ版、CI、レビュー、投稿の順に、結果だけを並べる。説明は、結果の名前だけでは誤解するときに残す。
 * 成功や件数が承認や指示ではないことは、「レビューと投稿の詳細」で一度だけ伝える。
 */
function headlines({ github, pending, review }: PullActivity): ProofLine[] {
  // 取り込んだ記録がなければ、記録がないことを示す 1 件だけになる。
  const [source, ci, posts] = github;
  const lines = [source];
  if (ci) lines.push(ci.tone === 'good' ? { ...ci, text: '' } : ci);
  lines.push(reviewLine(review));
  if (posts) {
    const left =
      pending.length > 0 &&
      say(
        `レビューの内訳にない投稿が ${pending.length} 件あります。`,
        `${amount(pending.length, 'comment is', 'comments are')} not in the review details.`,
      );
    // 欠けがあるときは、件数が全部ではないことも残す。
    lines.push({ ...posts, text: sentences(left, posts.tone === 'hold' && posts.text) });
  }
  return lines;
}

/** 発行した PR の、GitHub から取り込んだものとレビューの要点。 */
function PullStatus({ activity }: { activity: PullActivity }) {
  const { record, review } = activity;
  const gist = written([
    [say('CI の変化', 'Change in CI'), review?.ciChange ?? ''],
    [say('レビューの要点', 'Review summary'), review?.summary ?? ''],
  ]);
  return (
    <Section title={say('PR の確認状況', 'PR review and CI status')}>
      {record && (
        <div className="mb-3">
          <Hint>{record}</Hint>
        </div>
      )}
      <dl className="grid gap-x-6 gap-y-3 text-sm leading-6 @md:grid-cols-2 @3xl:grid-cols-4">
        {/* 項目名は言語で変わるので、並びの位置で見分ける。 */}
        {headlines(activity).map(({ label, name, text, tone }, index) => (
          <div key={index} className="min-w-0">
            <dt className="text-xs leading-5 text-muted-foreground">{name}</dt>
            <dd>
              <StatusText tone={tone}>{label}</StatusText>
              {text && <span className="block text-foreground [overflow-wrap:anywhere]">{text}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {gist.length > 0 && (
        <div className="mt-3">
          <Facts rows={gist} />
        </div>
      )}
    </Section>
  );
}

/** 続け方、レビューの内訳、投稿の原文。要点と根拠を読んだ後に、確かめたいものだけを開く。 */
function PullRecords({ activity }: { activity: PullActivity }) {
  const { excluded, next, past, pending, review, unsorted } = activity;
  return (
    <Section title={say('レビューと投稿の詳細', 'Review and comment details')}>
      {next.length > 0 && (
        <>
          <Subheading>{say('次にできること', 'What you can do next')}</Subheading>
          <Bullets items={next} />
        </>
      )}
      <div className="mt-4 border-t border-border">
        {review && (
          <Fold open={review.tone === 'attention'} summary={say('レビューの内訳', 'Review details')}>
            <ReviewDetails review={review} />
          </Fold>
        )}
        {pending.length > 0 && (
          <Fold
            open
            summary={say(
              `レビューの内訳にない投稿 · ${pending.length} 件`,
              `Comments not in the review details · ${pending.length}`,
            )}
          >
            <Posts rows={pending} />
          </Fold>
        )}
        {excluded.length > 0 && (
          <Fold
            summary={say(
              `現在はレビュー対象外の投稿 · ${excluded.length} 件`,
              `Comments not currently covered by the review · ${excluded.length}`,
            )}
          >
            <Posts rows={excluded} />
          </Fold>
        )}
        {past && <PastReview review={past} />}
      </div>
      {unsorted && (
        <Hint>
          {say(
            '投稿ごとの扱いを、このサーバーから受け取れていません。投稿は GitHub で確認してください。',
            'This server did not report how each comment was handled. Check the comments on GitHub.',
          )}
        </Hint>
      )}
      <Hint>
        {say(
          'レビュー、投稿、CI は、人が判断するための材料です。成功や指摘なしの結果、コメント、Approve を、この依頼の承認や指示としては扱いません。',
          'The review, comments, and CI are there to help a person decide. A passing result, a review with no findings, a comment, or an Approve is not treated as an approval of this task or an instruction for it.',
        )}
      </Hint>
    </Section>
  );
}
