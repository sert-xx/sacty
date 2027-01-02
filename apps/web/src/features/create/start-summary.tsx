import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { say } from '@/lib/locale';
import type { Outcome } from './outcome';

interface StartSummaryProps {
  id: string;
  /** 説明できるだけの選択が決まるまでは null。 */
  outcome: Outcome | null;
  /** 説明に足りないもの。日本語では「と」の前、英語では Once の後に続く節を、今の言語で渡す。 */
  waiting: string;
  /**
   * プロジェクトに、今は受け付けない依頼があるときだけ渡す。id は案内の文に付ける。
   * この依頼が当てはまるかは文章でしか届かないので、ここでは決めず、本人に確かめてもらう。
   */
  limited: { id: string; onShow: () => void } | null;
  /** 送る前に必ず知らせること。送信ボタンの説明にも使うので、それぞれに id を付ける。 */
  simulated: ReactNode;
  recipients: ReactNode;
  drafting: ReactNode;
}

/** 送る前に、読む範囲、送信先、書き込み先、届くものを 1 か所で確かめられるようにする。 */
export function StartSummary(props: StartSummaryProps) {
  const { id, outcome, waiting, limited, simulated, recipients, drafting } = props;
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-1.5 text-sm">
      <h2 id={id} className="text-sm">
        {limited ? say('受け付けられた場合', 'If the task is accepted') : say('依頼すると', 'When you submit')}
      </h2>
      {limited ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 pb-1">
          <p id={limited.id} className="min-w-0 wrap-anywhere">
            {say(
              '今は受け付けない依頼があります。この依頼が当てはまらないか、先に確かめてください。',
              'Some tasks are not accepted right now. First check whether this applies to your task.',
            )}
          </p>
          <Button variant="outline" size="sm" onClick={limited.onShow}>
            {say('受け付けない依頼を見る', 'See which tasks are not accepted')}
          </Button>
        </div>
      ) : null}
      {outcome ? (
        <dl className="divide-y divide-border border-y border-border">
          <Row label={say('読めるもの', 'What can be read')}>
            <p>{outcome.reading}</p>
          </Row>
          <Row label={say('AI への送信', 'Sent to AI')}>
            {simulated}
            {recipients}
            {simulated || recipients ? null : <p>{outcome.unsent}</p>}
          </Row>
          <Row label={say('コード・PR への書き込み', 'Code and PR changes')}>
            {drafting || <p>{outcome.writing}</p>}
          </Row>
          <Row label={say('最初に届くもの', 'First result')}>
            <p>{outcome.receiving}</p>
          </Row>
        </dl>
      ) : (
        <p className="text-muted-foreground">
          {say(
            `${waiting}と、読む範囲、送信先、書き込み先、届くものを表示します。`,
            `Once ${waiting}, this shows what is read, where it is sent, where changes are written, and what you receive.`,
          )}
        </p>
      )}
    </section>
  );
}

/** 名前と内容の 1 行。dl の中に並べる。 */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-x-4 gap-y-1 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 space-y-1 wrap-anywhere">{children}</dd>
    </div>
  );
}
