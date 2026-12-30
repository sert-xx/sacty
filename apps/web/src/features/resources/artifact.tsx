'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Api } from '@/lib/api';
import { lookup } from '@/lib/lookup';
import type { Artifact, Citation, InspectionItem, PageDocument, Trial } from '@/lib/types';
import { citationRef, messageOf, refLabel, splitRef } from './model';
import { Bullets, Code, ErrorText, Facts, Fold, Hint, Prose, ReadDialog, RefButton } from './parts';
import { loadArtifact } from './requests';

const trialNames: Record<Trial['status'], string> = {
  verified: '検証・レビュー済み',
  check_failed: '検証不成立・レビュー前',
  changes_requested: '検証後に要修正',
};

const inspectionNames: Record<InspectionItem['status'], string> = {
  pass: '適合',
  difference: '違いあり',
  unknown: '検査不能',
};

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
      {edition && <Hint>資料版 {edition}</Hint>}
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
        const place = item.source === '@request' ? '依頼と補足' : item.source;
        return (
          <li key={`${index} ${item.source}`} className="space-y-1">
            {item.criterion ? <Hint>条件 {item.criterion}</Hint> : null}
            <Prose>{item.fact}</Prose>
            <Fold summary={`${place}${item.line ? ` · ${item.line} 行目` : ''}`}>
              {ref && <RefButton target={ref} onOpen={onOpen} />}
              <Code label="引用した原文">{item.quote}</Code>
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
        <Heading>{`試作結果 · ${lookup(trialNames, trial.status) ?? '状態を確認できません'}`}</Heading>
        <Prose>{title}</Prose>
        <Facts
          rows={[
            ['実装担当の最終報告', trial.summary],
            ['判断', trial.decision],
            ['必須検証', `${trial.required} 件中 ${exits.length} 件を実行`],
            ['終了コード', exits.join('、') || 'なし'],
            ['差分', trial.digest.slice(0, 12)],
          ]}
        />
        <Hint>記録時点の候補です。マージや提供開始は未確認です。次の依頼にコードは適用しません。</Hint>
      </section>
      <ListBlock title="検証時の注意" items={trial.notes} />
      <ListBlock title="試作時の条件" items={trial.criteria} />
    </>
  );
}

function InspectionBody({ report, base }: { report: NonNullable<Artifact['inspection']>; base: string }) {
  return (
    <section className="space-y-3">
      <Heading>点検結果</Heading>
      <Prose>{report.summary}</Prose>
      {(report.items ?? []).map((item) => (
        <article key={`${item.check} ${item.rule}`} className="space-y-1 border-t pt-3">
          <h4 className="text-sm font-medium wrap-anywhere">
            {lookup(inspectionNames, item.status) ?? '判定なし'} · {item.title}
          </h4>
          <Prose>{item.scope}</Prose>
          {item.status !== 'pass' && <Prose>条件を外れた場合：{item.impact}</Prose>}
          <Hint>
            検証 {item.check} · {item.exit === undefined ? '判定なし' : `終了コード ${item.exit}`}
          </Hint>
        </article>
      ))}
      <Hint>
        対象版 <code className="font-mono text-xs">{base.slice(0, 12)}</code> · {report.limit}
      </Hint>
    </section>
  );
}

function ArtifactBody({ artifact, onOpen }: { artifact: Artifact; onOpen: (ref: string) => void }) {
  const { content, trial, inspection } = artifact;
  const { proposal, epic, page } = content;
  const evidence = content.evidence ?? [];
  return (
    <div className="space-y-5">
      {artifact.from?.length ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Hint>参照元</Hint>
          {artifact.from.map((ref) => (
            <RefButton key={ref} target={ref} onOpen={onOpen} />
          ))}
        </div>
      ) : null}
      {trial && <TrialBody trial={trial} title={artifact.title} />}
      {inspection && <InspectionBody report={inspection} base={artifact.base} />}
      {proposal && (
        <section className="space-y-3">
          <Heading>提案時の原文</Heading>
          <Prose>{proposal.goal}</Prose>
          <Hint>承認前の提案です。編集した条件や後の判断は含まれません。</Hint>
          <ListBlock title="受け入れ条件" items={proposal.criteria} />
          <ListBlock title="方針" items={proposal.approach} />
          <ListBlock title="対象外" items={proposal.excludes} />
          {proposal.question && (
            <>
              <Heading>確認事項</Heading>
              <Prose>{proposal.question}</Prose>
            </>
          )}
        </section>
      )}
      {page && (
        <section className="space-y-2">
          <Heading>利用者向けの下書き</Heading>
          <PageBody page={page} />
          <Hint>ここまでが案内の本文です。以下の根拠や補足は公開されません。</Hint>
        </section>
      )}
      {content.answer && (
        <section className="space-y-2">
          <Heading>調査結果</Heading>
          <Prose>{content.answer}</Prose>
        </section>
      )}
      {epic && (
        <>
          <section className="space-y-3">
            <Heading>{`エピック案 · ${epic.title}`}</Heading>
            <Facts
              rows={[
                ['対象者', epic.audience],
                ['課題', epic.problem],
                ['目指す変化', epic.outcome],
                ['測り方', epic.measure],
              ]}
            />
          </section>
          <ListBlock title="受け入れ条件" items={epic.acceptance} />
          <ListBlock title="対象外" items={epic.excludes} />
        </>
      )}
      <ListBlock title="仮説" items={content.assumptions} />
      <ListBlock title="未確認・未決事項" items={content.unknowns} />
      {evidence.length > 0 && (
        <section className="space-y-2">
          <Heading>{`根拠 ${evidence.length} 件`}</Heading>
          <Citations artifact={artifact} items={evidence.slice(0, 4)} onOpen={onOpen} />
          {evidence.length > 4 && (
            <Fold summary={`残りの根拠 ${evidence.length - 4} 件を表示`}>
              <Citations artifact={artifact} items={evidence.slice(4)} start={5} onOpen={onOpen} />
            </Fold>
          )}
        </section>
      )}
      <Fold summary={trial ? '依頼原文と基準版' : '依頼原文と選択理由'}>
        <Heading>{artifact.title}</Heading>
        <Prose>{artifact.request}</Prose>
        {artifact.criteria?.length ? <Bullets items={artifact.criteria} /> : null}
        {(artifact.corrections ?? []).map((correction, index) => (
          <div key={`${index} ${correction.revision ?? 0}`} className="space-y-1">
            <Heading>{`人の補足${correction.revision ? ` · r${correction.revision}` : ''}`}</Heading>
            <Hint>{correction.question}</Hint>
            <Prose>{correction.answer}</Prose>
          </div>
        ))}
        {content.reason && (
          <>
            <Heading>選択理由</Heading>
            <Prose>{content.reason}</Prose>
          </>
        )}
        <Facts
          rows={[
            ['成果の版', artifact.ref],
            ['基準版', artifact.base],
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
    <ReadDialog title={`参照した成果 · ${refLabel(ref)}`} onClose={onClose}>
      {(trail.length > 1 || owner !== current) && (
        <div className="flex flex-wrap gap-2">
          {trail.length > 1 && (
            <Button size="sm" variant="outline" onClick={() => setTrail((refs) => refs.slice(0, -1))}>
              前の成果に戻る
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
              元の依頼を開く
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
  const [error, setError] = useState('');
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
      (failure: unknown) => {
        if (live) setError(messageOf(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [target, attempt]);

  if (artifact) return <ArtifactBody artifact={artifact} onOpen={onOpen} />;
  if (!error) {
    return (
      <p role="status" className="text-muted-foreground">
        成果を読み込んでいます…
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <ErrorText>{error}</ErrorText>
      <Button
        variant="outline"
        onClick={() => {
          setError('');
          setAttempt((count) => count + 1);
        }}
      >
        もう一度読み込む
      </Button>
    </div>
  );
}
