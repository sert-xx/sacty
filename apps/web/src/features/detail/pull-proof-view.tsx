'use client';

import { ReportGroups } from './decision';
import { Bullets, Code, Hint, ProofRow, Section, Subheading, TextButton, useNavigation } from './parts';
import { type PullProof, pullProof } from './pull-proof';
import type { DetailView } from './types';

/** 開いて示す例の数。残りは「検証・判断」で読める。 */
const SHOWN = 3;

function Reading({ value }: { value: string }) {
  return value === '' ? <em className="text-muted-foreground">空文字</em> : <Code>{value}</Code>;
}

function Examples({ rows }: { rows: PullProof['changed'] }) {
  return (
    <dl className="space-y-2 text-sm leading-6">
      {rows.map(({ after, before, input }, index) => (
        <div key={`${index}:${input}`} className="grid gap-x-4 @2xl:grid-cols-2">
          <dt>
            <Code>{input}</Code>
          </dt>
          <dd className="min-w-0">
            {before !== after && (
              <>
                <span className="text-muted-foreground">変更前 </span>
                <Reading value={before} />
                <span className="text-muted-foreground"> → 変更後 </span>
              </>
            )}
            <Reading value={after} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 変わった例と、変わらなかった例の見せ方をそろえる。壊していない根拠も、開かずに読めるようにする。 */
function ExampleList({ title, rows }: { title: string; rows: PullProof['changed'] }) {
  if (!rows.length) return null;
  const left = rows.length - SHOWN;
  return (
    <>
      <Subheading>
        {title} · {rows.length} 件
      </Subheading>
      <Examples rows={rows.slice(0, SHOWN)} />
      {left > 0 && <Hint>残り {left} 件は「根拠をすべて見る」で確認できます。</Hint>}
    </>
  );
}

function Proof({ proof }: { proof: PullProof }) {
  const { openTab } = useNavigation();
  const { cautions, changed, groups, kept, operation, scope } = proof;
  return (
    <Section
      title="指摘と動作の確認"
      aside={<TextButton onClick={() => openTab('evidence')}>根拠をすべて見る</TextButton>}
    >
      <Hint>{scope}</Hint>
      <ReportGroups groups={groups} />
      {operation && (
        <ProofRow name="操作の比較" tone={operation.tone} label={operation.label}>
          {operation.text}
        </ProofRow>
      )}
      <ExampleList title="結果が変わった例" rows={changed} />
      <ExampleList title="変更前と同じ結果の例" rows={kept} />
      {changed.length + kept.length > 0 ? (
        <Hint>同じ検証を変更前と変更後に実行した結果です。ここにない動作は比べていません。</Hint>
      ) : (
        !operation && <Hint>変更前と変更後を実行して比べられた結果はありません。</Hint>
      )}
      {cautions.length > 0 && (
        <>
          <Subheading>未確認の点と注意 · {cautions.length} 件</Subheading>
          <Bullets items={cautions} />
        </>
      )}
    </Section>
  );
}

/** 指摘の確認と、動作の根拠。PR で承認する依頼に、示せる記録があるときだけ出す。 */
export function PullProofSection({ view }: { view: DetailView }) {
  const proof = pullProof(view);
  return proof && <Proof proof={proof} />;
}
