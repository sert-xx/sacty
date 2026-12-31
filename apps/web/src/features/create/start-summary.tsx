import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import type { Outcome } from './outcome';

interface StartSummaryProps {
  id: string;
  /** 説明できるだけの選択が決まるまでは null。 */
  outcome: Outcome | null;
  /** 説明に足りないもの。 */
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
        {limited ? '受け付けられた場合' : '依頼すると'}
      </h2>
      {limited ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 pb-1">
          <p id={limited.id} className="min-w-0 wrap-anywhere">
            今は受け付けない依頼があります。この依頼が当てはまらないか、先に確かめてください。
          </p>
          <Button variant="outline" size="sm" onClick={limited.onShow}>
            受け付けない依頼を見る
          </Button>
        </div>
      ) : null}
      {outcome ? (
        <dl className="divide-y divide-border border-y border-border">
          <Row label="読めるもの">
            <p>{outcome.reading}</p>
          </Row>
          <Row label="AI への送信">
            {simulated}
            {recipients}
            {simulated || recipients ? null : <p>{outcome.unsent}</p>}
          </Row>
          <Row label="書き込み">{drafting || <p>{outcome.writing}</p>}</Row>
          <Row label="最初に届くもの">
            <p>{outcome.receiving}</p>
          </Row>
        </dl>
      ) : (
        <p className="text-muted-foreground">
          {waiting}と、読む範囲、送信先、書き込み先、届くものを表示します。
        </p>
      )}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 space-y-1 wrap-anywhere">{children}</dd>
    </div>
  );
}
