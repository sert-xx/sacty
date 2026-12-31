'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Api } from '@/lib/api';
import { read, say, type Text, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { Artifact, Citation, InspectionItem, PageDocument, Trial } from '@/lib/types';
import { amount, citationRef, type Failure, failureText, refLabel, splitRef } from './model';
import { Bullets, Code, ErrorText, Facts, Fold, Hint, Prose, ReadDialog, RefButton } from './parts';
import { loadArtifact } from './requests';

const trialNames: Record<Trial['status'], Text> = {
  verified: text('検証・レビュー済み', 'Checked and reviewed'),
  check_failed: text('検証不成立・レビュー前', 'Checks not passed, not reviewed'),
  changes_requested: text('検証後に要修正', 'Changes needed after checks'),
};
const unknownTrial = text('状態を確認できません', 'Status could not be confirmed');

const inspectionNames: Record<InspectionItem['status'], Text> = {
  pass: text('適合', 'Pass'),
  difference: text('違いあり', 'Difference found'),
  unknown: text('検査不能', 'Could not be inspected'),
};
const unjudged = text('判定なし', 'No result');

function Heading({ children }: { children: string }) {
  return <h3 className="text-sm wrap-anywhere">{children}</h3>;
}

function ListBlock({ title, items }: { title: string; items: string[] | undefined }) {
  if (!items?.length) return null;
  return (
    <section className="space-y-2">
      <Heading>{title}</Heading>
      <Bullets items={items} />
    </section>
  );
}

export function PageBody({ page, edition }: { page: PageDocument; edition?: string }) {
  return (
    <article className="space-y-3 rounded-lg border px-4 py-4">
      <h3 className="text-base wrap-anywhere">{page.title}</h3>
      <Prose>{page.intro}</Prose>
      {page.sections.map((section, index) => (
        <section key={`${index} ${section.heading}`} className="space-y-2">
          <h4 className="text-sm font-semibold wrap-anywhere">{section.heading}</h4>
          {section.paragraphs.map((paragraph, position) => (
            <Prose key={`${position} ${paragraph}`}>{paragraph}</Prose>
          ))}
        </section>
      ))}
      {/* ページには、画面の言語によらず「資料版」と載る。送る内容の確認なので、英語でもそれを示す。 */}
      {edition && (
        <Hint>
          {say(`資料版 ${edition}`, `Document version ${edition}, shown on the page as “資料版 ${edition}”`)}
        </Hint>
      )}
    </article>
  );
}

function Citations({
  artifact,
  items,
  start = 1,
  onOpen,
}: {
  artifact: Artifact;
  items: Citation[];
  start?: number;
  onOpen: (ref: string) => void;
}) {
  return (
    <ol start={start} className="list-decimal space-y-3 pl-5 text-sm">
      {items.map((item, index) => {
        const ref = citationRef(artifact, item);
        const place = item.source === '@request' ? say('依頼と補足', 'Request and added input') : item.source;
        const line = item.line ? ` · ${say(`${item.line} 行目`, `line ${item.line}`)}` : '';
        return (
          <li key={`${index} ${item.source}`} className="space-y-1">
            {item.criterion ? (
              <Hint>
                {say('条件', 'Condition')} {item.criterion}
              </Hint>
            ) : null}
            <Prose>{item.fact}</Prose>
            <Fold summary={`${place}${line}`}>
              {ref && <RefButton target={ref} onOpen={onOpen} />}
              <Code label={say('引用した原文', 'Quoted source text')}>{item.quote}</Code>
            </Fold>
          </li>
        );
      })}
    </ol>
  );
}

function TrialBody({ trial, title }: { trial: Trial; title: string }) {
  const exits = trial.exits ?? [];
  return (
    <>
      <section className="space-y-3">
        <Heading>
          {`${say('試作結果', 'Prototype result')} · ${read(lookup(trialNames, trial.status) ?? unknownTrial)}`}
        </Heading>
        <Prose>{title}</Prose>
        <Facts
          rows={[
            [say('実装担当の最終報告', 'Final report from the implementing agent'), trial.summary],
            [say('判断', 'Decision'), trial.decision],
            [
              say('必須検証', 'Required checks'),
              say(
                `${trial.required} 件中 ${exits.length} 件を実行`,
                `${exits.length} of ${trial.required} run`,
              ),
            ],
            [say('終了コード', 'Exit codes'), exits.join(say('、', ', ')) || say('なし', 'None')],
            [say('差分', 'Diff'), trial.digest.slice(0, 12)],
          ]}
        />
        <Hint>
          {say(
            '記録時点の候補です。マージや提供開始は未確認です。次の依頼にコードは適用しません。',
            'This is the candidate at the time of recording. Whether it was merged or released is not confirmed. Its code is not applied to the next task.',
          )}
        </Hint>
      </section>
      <ListBlock title={say('検証時の注意', 'Cautions from the checks')} items={trial.notes} />
      <ListBlock title={say('試作時の条件', 'Conditions for the prototype')} items={trial.criteria} />
    </>
  );
}

function InspectionBody({ report, base }: { report: NonNullable<Artifact['inspection']>; base: string }) {
  return (
    <section className="space-y-3">
      <Heading>{say('点検結果', 'Inspection result')}</Heading>
      <Prose>{report.summary}</Prose>
      {(report.items ?? []).map((item) => (
        <article key={`${item.check} ${item.rule}`} className="space-y-1 border-t pt-3">
          <h4 className="text-sm font-medium wrap-anywhere">
            {read(lookup(inspectionNames, item.status) ?? unjudged)} · {item.title}
          </h4>
          <Prose>{item.scope}</Prose>
          {item.status !== 'pass' && (
            <Prose>
              {say('条件を外れた場合：', 'If the condition is not met: ')}
              {item.impact}
            </Prose>
          )}
          <Hint>
            {say('検証', 'Check')} {item.check} ·{' '}
            {item.exit === undefined
              ? read(unjudged)
              : say(`終了コード ${item.exit}`, `Exit code ${item.exit}`)}
          </Hint>
        </article>
      ))}
      <Hint>
        {say('対象版', 'Inspected version')} <code className="font-mono text-xs">{base.slice(0, 12)}</code> ·{' '}
        {report.limit}
      </Hint>
    </section>
  );
}

export function ArtifactBody({ artifact, onOpen }: { artifact: Artifact; onOpen: (ref: string) => void }) {
  const { content, trial, inspection } = artifact;
  const { proposal, epic, page } = content;
  const evidence = content.evidence ?? [];
  const acceptance = say('受け入れ条件', 'Acceptance criteria');
  const excluded = say('対象外', 'Out of scope');
  return (
    <div className="space-y-5">
      {artifact.from?.length ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Hint>{say('参照元', 'Sources')}</Hint>
          {artifact.from.map((ref) => (
            <RefButton key={ref} target={ref} onOpen={onOpen} />
          ))}
        </div>
      ) : null}
      {trial && <TrialBody trial={trial} title={artifact.title} />}
      {inspection && <InspectionBody report={inspection} base={artifact.base} />}
      {proposal && (
        <section className="space-y-3">
          <Heading>{say('提案時の原文', 'Original plan')}</Heading>
          <Prose>{proposal.goal}</Prose>
          <Hint>
            {say(
              '承認前の提案です。編集した条件や後の判断は含まれません。',
              'This is the plan before approval. Edited conditions and later decisions are not included.',
            )}
          </Hint>
          <ListBlock title={acceptance} items={proposal.criteria} />
          <ListBlock title={say('方針', 'Approach')} items={proposal.approach} />
          <ListBlock title={excluded} items={proposal.excludes} />
          {proposal.question && (
            <>
              <Heading>{say('確認事項', 'Question')}</Heading>
              <Prose>{proposal.question}</Prose>
            </>
          )}
        </section>
      )}
      {page && (
        <section className="space-y-2">
          <Heading>{say('利用者向けの下書き', 'User-facing draft')}</Heading>
          <PageBody page={page} />
          <Hint>
            {say(
              'ここまでが案内の本文です。以下の根拠や補足は公開されません。',
              'The text for users ends here. The evidence and notes below are not published.',
            )}
          </Hint>
        </section>
      )}
      {content.answer && (
        <section className="space-y-2">
          <Heading>{say('調査結果', 'Findings')}</Heading>
          <Prose>{content.answer}</Prose>
        </section>
      )}
      {epic && (
        <>
          <section className="space-y-3">
            <Heading>{`${say('エピック案', 'Epic draft')} · ${epic.title}`}</Heading>
            <Facts
              rows={[
                [say('対象者', 'Audience'), epic.audience],
                [say('課題', 'Problem'), epic.problem],
                [say('目指す変化', 'Desired outcome'), epic.outcome],
                [say('測り方', 'How to measure'), epic.measure],
              ]}
            />
          </section>
          <ListBlock title={acceptance} items={epic.acceptance} />
          <ListBlock title={excluded} items={epic.excludes} />
        </>
      )}
      <ListBlock title={say('仮説', 'Assumptions')} items={content.assumptions} />
      <ListBlock title={say('未確認・未決事項', 'Unverified or undecided')} items={content.unknowns} />
      {evidence.length > 0 && (
        <section className="space-y-2">
          <Heading>
            {say(`根拠 ${evidence.length} 件`, `Evidence · ${amount(evidence.length, 'item', 'items')}`)}
          </Heading>
          <Citations artifact={artifact} items={evidence.slice(0, 4)} onOpen={onOpen} />
          {evidence.length > 4 && (
            <Fold
              summary={say(
                `残りの根拠 ${evidence.length - 4} 件を表示`,
                `Show ${amount(evidence.length - 4, 'more item', 'more items')} of evidence`,
              )}
            >
              <Citations artifact={artifact} items={evidence.slice(4)} start={5} onOpen={onOpen} />
            </Fold>
          )}
        </section>
      )}
      <Fold
        summary={
          trial
            ? say('依頼原文と基準版', 'Original request and base version')
            : say('依頼原文と選択理由', 'Original request and reason for selection')
        }
      >
        <Heading>{artifact.title}</Heading>
        <Prose>{artifact.request}</Prose>
        {artifact.criteria?.length ? <Bullets items={artifact.criteria} /> : null}
        {(artifact.corrections ?? []).map((correction, index) => (
          <div key={`${index} ${correction.revision ?? 0}`} className="space-y-1">
            <Heading>
              {`${say('人の補足', 'Input from a person')}${correction.revision ? ` · r${correction.revision}` : ''}`}
            </Heading>
            <Hint>{correction.question}</Hint>
            <Prose>{correction.answer}</Prose>
          </div>
        ))}
        {content.reason && (
          <>
            <Heading>{say('選択理由', 'Reason for selection')}</Heading>
            <Prose>{content.reason}</Prose>
          </>
        )}
        <Facts
          rows={[
            [say('成果の版', 'Result version'), artifact.ref],
            [say('基準版', 'Base version'), artifact.base],
          ]}
        />
      </Fold>
    </div>
  );
}

/** 出典をたどっても戻れるように、開いた順を持つ。 */
export function ArtifactDialog({
  api,
  initial,
  current,
  select,
  onClose,
}: {
  api: Api;
  initial: string;
  current: string;
  select: (id: string) => void;
  onClose: () => void;
}) {
  const [trail, setTrail] = useState([initial]);
  const ref = trail.at(-1) ?? initial;
  const owner = splitRef(ref).task;
  return (
    <ReadDialog title={`${say('参照した成果', 'Referenced result')} · ${refLabel(ref)}`} onClose={onClose}>
      {(trail.length > 1 || owner !== current) && (
        <div className="flex flex-wrap gap-2">
          {trail.length > 1 && (
            <Button size="sm" variant="outline" onClick={() => setTrail((refs) => refs.slice(0, -1))}>
              {say('前の成果に戻る', 'Back to previous result')}
            </Button>
          )}
          {owner !== current && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onClose();
                select(owner);
              }}
            >
              {say('元の依頼を開く', 'Open original task')}
            </Button>
          )}
        </div>
      )}
      <LoadedArtifact key={ref} api={api} target={ref} onOpen={(next) => setTrail((refs) => [...refs, next])} />
    </ReadDialog>
  );
}

function LoadedArtifact({ api, target, onOpen }: { api: Api; target: string; onOpen: (ref: string) => void }) {
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [attempt, setAttempt] = useState(0);
  // 親の再描画で api が作り直されても、読みかけの成果を取り直さない。
  const client = useRef(api);
  useEffect(() => {
    client.current = api;
  }, [api]);

  useEffect(() => {
    let live = true;
    loadArtifact(client.current, target).then(
      (value) => {
        if (live) setArtifact(value);
      },
      (cause: unknown) => {
        if (live) setFailure({ cause });
      },
    );
    return () => {
      live = false;
    };
  }, [target, attempt]);

  if (artifact) return <ArtifactBody artifact={artifact} onOpen={onOpen} />;
  if (!failure) {
    return (
      <p role="status" className="text-muted-foreground">
        {say('成果を読み込んでいます…', 'Loading the result…')}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <ErrorText>{failureText(failure)}</ErrorText>
      <Button
        variant="outline"
        onClick={() => {
          setFailure(null);
          setAttempt((count) => count + 1);
        }}
      >
        {say('もう一度読み込む', 'Load again')}
      </Button>
    </div>
  );
}
