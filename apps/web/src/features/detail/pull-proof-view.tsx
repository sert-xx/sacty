'use client';

import { amount } from '@/features/actions/labels';
import { say } from '@/lib/locale';
import { ReportGroups } from './decision';
import { Bullets, Code, Hint, ProofRow, Section, Subheading, TextButton, useNavigation } from './parts';
import { type PullProof, pullProof } from './pull-proof';
import type { DetailView } from './types';

/** 開いて示す例の数。残りは「検証・判断」で読める。 */
const SHOWN = 3;

function Reading({ value }: { value: string }) {
  return value === '' ? (
    <em className="text-muted-foreground">{say('空文字', 'Empty string')}</em>
  ) : (
    <Code>{value}</Code>
  );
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
                <span className="text-muted-foreground">{say('変更前 ', 'Before ')}</span>
                <Reading value={before} />
                <span className="text-muted-foreground">{say(' → 変更後 ', ' → After ')}</span>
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
      <Subheading>{say(`${title} · ${rows.length} 件`, `${title} · ${rows.length}`)}</Subheading>
      <Examples rows={rows.slice(0, SHOWN)} />
      {left > 0 && (
        <Hint>
          {say(
            `残り ${left} 件は「根拠をすべて見る」で確認できます。`,
            `Use “View all evidence” to see ${amount(left, 'more example')}.`,
          )}
        </Hint>
      )}
    </>
  );
}

function Proof({ proof }: { proof: PullProof }) {
  const { openTab } = useNavigation();
  const { cautions, changed, groups, kept, operation, scope } = proof;
  return (
    <Section
      title={say('指摘と動作の確認', 'Findings and behavior')}
      aside={
        <TextButton onClick={() => openTab('evidence')}>
          {say('根拠をすべて見る', 'View all evidence')}
        </TextButton>
      }
    >
      <Hint>{scope}</Hint>
      <ReportGroups groups={groups} />
      {operation && (
        <ProofRow
          name={say('操作の比較', 'Operation comparison')}
          tone={operation.tone}
          label={operation.label}
        >
          {operation.text}
        </ProofRow>
      )}
      <ExampleList title={say('結果が変わった例', 'Examples with a different result')} rows={changed} />
      <ExampleList title={say('変更前と同じ結果の例', 'Examples with the same result as before')} rows={kept} />
      {changed.length + kept.length > 0 ? (
        <Hint>
          {say(
            '同じ検証を変更前と変更後に実行した結果です。ここにない動作は比べていません。',
            'These are the results of running the same check before and after the change. Behavior not listed here was not compared.',
          )}
        </Hint>
      ) : (
        !operation && (
          <Hint>
            {say(
              '変更前と変更後を実行して比べられた結果はありません。',
              'There are no results that could be compared by running before and after the change.',
            )}
          </Hint>
        )
      )}
      {cautions.length > 0 && (
        <>
          <Subheading>
            {say(
              `未確認の点と注意 · ${cautions.length} 件`,
              `Unconfirmed points and cautions · ${cautions.length}`,
            )}
          </Subheading>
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
