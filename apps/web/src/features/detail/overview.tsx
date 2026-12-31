'use client';

import { isHeld } from '@/features/actions/available';
import { ArtifactBody, BriefBody, Citations, Origins } from './artifact';
import { Reconsideration, TestEdits, Withdrawals } from './cautions';
import { authNotice } from './cost';
import { DiffStats } from './diff-view';
import { CheckLog, EvidenceSummary } from './evidence';
import { nameOf, WORKING } from './labels';
import {
  type AnswerRow,
  answerRows,
  attention,
  exchangeNote,
  fixedFacts,
  followUpFacts,
  list,
  pullNotice,
  running,
  selectionFacts,
  selectionMethod,
  unmetAnswers,
} from './model';
import {
  Bullets,
  Callout,
  Code,
  Facts,
  Fold,
  GitHubLink,
  Hint,
  Prose,
  Section,
  Subheading,
  TextButton,
  useNavigation,
} from './parts';
import { PullPanel } from './pull-view';
import { Outputs, SourceNotice } from './sources';
import type { BriefView, CitationView, DetailView, TaskView } from './types';

function Notices({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const { task: t } = view;
  const notice = attention(view);
  const label = notice?.evidence;
  const pull = pullNotice(view);
  const login = authNotice(view);
  return (
    <>
      {notice && (
        <Callout tone="attention" title={notice.title}>
          <Prose>{notice.body}</Prose>
          {label && <TextButton onClick={() => openTab('evidence')}>{label}</TextButton>}
        </Callout>
      )}
      {pull && (
        <Callout tone={pull.tone} title={pull.title}>
          <Prose>{pull.body}</Prose>
          <Facts rows={pull.facts} />
          {t.published_url && <GitHubLink url={t.published_url} label="PR を開く" />}
        </Callout>
      )}
      {login && (
        <Callout tone="hold" title={login.title}>
          <Prose>{login.body}</Prose>
          <TextButton onClick={() => openTab('history')}>履歴で担当と費用を見る</TextButton>
        </Callout>
      )}
      {t.page_pending && (
        <Callout tone="hold" title="ページへの反映結果が未確認です">
          <Prose>「{t.page_pending.target}」の反映結果を照合してください。</Prose>
          <TextButton onClick={() => openTab('resources')}>関連情報で照合する</TextButton>
        </Callout>
      )}
      <Reconsideration view={view} />
      <Withdrawals view={view} />
      {!pull && t.published_url && (
        <Callout tone={isHeld(view) ? 'hold' : 'good'} title="ドラフト PR を作成しました">
          <Prose>
            {isHeld(view)
              ? '引き継ぎの停止か、参照元の警告があります。解消するまで、PR をマージしないでください。'
              : '変更の確認とマージは GitHub で行えます。'}
          </Prose>
          <GitHubLink url={t.published_url} label="PR を開く" />
        </Callout>
      )}
    </>
  );
}

/** 人が確かめる作業。理由と残りを先に示し、担当が書いた途中の結果は未検証と分かる形で畳む。 */
function Unmet({ task: t }: { task: TaskView }) {
  const items = list(t.unmet?.items);
  if (!items.length || running(t)) return null;
  return (
    <Section title="未実施の作業" count={items.length}>
      <ol>
        {items.map(({ done, feature, reason, remaining }, index) => (
          <li key={index}>
            <Subheading>
              {index + 1}. {feature}
            </Subheading>
            <Facts
              rows={[
                ['残る作業', remaining],
                ['必要な理由', reason],
              ]}
            />
            {done && (
              <Fold summary="ここまでに分かったこと（未検証）">
                <Prose>{done}</Prose>
              </Fold>
            )}
          </li>
        ))}
      </ol>
    </Section>
  );
}

function Answers({ title, rows }: { title: string; rows: readonly AnswerRow[] }) {
  if (!rows.length) return null;
  return (
    <Fold summary={`${title} · ${rows.length} 件`}>
      {rows.map(({ label, answer }, index) => (
        <div key={`${index}:${label}`}>
          <Subheading>{label}</Subheading>
          {answer.question && <Hint>{answer.question}</Hint>}
          <Prose>{answer.answer}</Prose>
        </div>
      ))}
    </Fold>
  );
}

/** 相談では成果だけを表示し「経緯と資料」がないため、どの依頼でも読める場所に置く。 */
function UnmetAnswers({ task: t }: { task: TaskView }) {
  const rows = unmetAnswers(t);
  if (!rows.length) return null;
  return (
    <div className="border-t border-border">
      <Answers title="未実施の作業への回答" rows={rows} />
    </div>
  );
}

function FixedContent({ task: t }: { task: TaskView }) {
  const rows = fixedFacts(t);
  if (!rows.length) return null;
  return (
    <div className="border-t border-border">
      <Fold summary="受付時に固定した内容">
        <Facts rows={rows} />
        <Hint>受付の後に Git が更新されても、この依頼は上に示した版を使い続けます。</Hint>
      </Fold>
    </div>
  );
}

function Preparation({ task: t }: { task: TaskView }) {
  const environment = t.environment;
  if (!environment) return null;
  const { baseline, survey } = environment;
  const method = selectionMethod(environment);
  const compared = selectionFacts(environment);
  const image = environment.resolved?.reference || environment.image;
  const state = baseline
    ? baseline.passed
      ? '変更前の検証に合格'
      : '変更前の検証に失敗あり'
    : environment.checking
      ? '変更前の検証を準備中'
      : '作業環境（変更前の検証は未実施）';
  const formatted = list(environment.formatting).reduce((total, item) => total + item.count, 0);
  return (
    <Fold open={needsPreparation(t)} summary={`${state} · ${environment.name || '未選択'}`}>
      <Facts
        rows={[
          ...(method ? [['選び方', method] as const] : []),
          [environment.name ? '選んだ理由' : '選択の状況', environment.reason],
          [
            'リポジトリ',
            [
              ...list(survey?.languages),
              `${survey?.files ?? 0} ファイル`,
              `${survey?.tests ?? 0} テストファイル候補`,
              `${list(survey?.ci).length} 本の CI 定義`,
            ].join('、'),
          ],
          ...(image ? [['イメージ', image] as const] : []),
        ]}
      />
      {compared.length > 0 && (
        <Fold open={!environment.name} summary="候補を比べた根拠">
          <Facts rows={compared} />
        </Fold>
      )}
      {environment.resolved && (
        <p>
          <Code>{environment.image}</Code>
        </p>
      )}
      {formatted > 0 && <Prose>実装後の書式調整 · Biome で延べ {formatted} ファイルを整形しました。</Prose>}
      {baseline && baseline.owner !== t.id && (
        <p className="text-sm">
          検証記録を再利用 · <Code>{baseline.owner}</Code>
        </p>
      )}
      {baseline && !baseline.passed && <Prose>実装後は全検証の合格が必要です。</Prose>}
      {list(baseline?.checks).map((check, index) => (
        <CheckLog key={`${index}:${list(check.command).join(' ')}`} check={check} />
      ))}
    </Fold>
  );
}

function needsPreparation(t: TaskView): boolean {
  const undecided = t.stage === 'choose' && t.state === 'blocked';
  return t.input.mode === 'prepare' || t.environment?.baseline?.passed === false || undecided;
}

function ChangeSummary({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const { exchange, revised } = view;
  const candidate = view.task.candidate;
  if (!candidate) return null;
  const paths = list(candidate.paths);
  const past = <TextButton onClick={() => openTab('history')}>履歴でこれまでのやり取りを見る</TextButton>;
  return (
    <>
      {exchange && (
        <Section title="修正の確認" aside={past}>
          <Facts rows={followUpFacts(view)} />
          <Hint>{exchangeNote(exchange)}</Hint>
        </Section>
      )}
      {/* 修正が済んだ後に別の作業を始めると、指摘は並べない。読む場所だけを残す。 */}
      <Section title={exchange ? '今の版の変更' : '変更の概要'} aside={!exchange && revised && past}>
        {/* 返答で作られた版の報告は、上に示した最新の返答と同じ文になる。 */}
        {exchange?.latest?.kind !== 'candidate' && (
          <>
            <p className="mb-1 text-xs text-muted-foreground">実装担当の報告（この版の作成時）</p>
            <Prose>{candidate.summary}</Prose>
          </>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-y border-border py-2.5 text-sm">
          <span>{paths.length} ファイル</span>
          <DiffStats added={candidate.added} deleted={candidate.deleted} />
          <span className="min-w-0 flex-1 basis-40">
            <Code>
              {paths[0]}
              {paths.length > 1 ? ' ほか' : ''}
            </Code>
          </span>
          <TextButton onClick={() => openTab('diff')}>差分を見る</TextButton>
        </div>
        {candidate.size_notice && <Hint>{candidate.size_notice}</Hint>}
      </Section>
    </>
  );
}

function Purpose({ task: t, brief }: { task: TaskView; brief: BriefView }) {
  return (
    <>
      <Section title={t.stage === 'plan' && t.state !== 'proposal' ? '前回の提案' : '目的'}>
        <Prose>{brief.goal}</Prose>
      </Section>
      {brief.question && t.state === 'proposal' && (
        <Callout tone="attention" title="確認したいこと">
          <Prose>{brief.question}</Prose>
        </Callout>
      )}
    </>
  );
}

function Request({ task: t }: { task: TaskView }) {
  return (
    <>
      <Section title="依頼内容">
        <Prose>{t.input.request || t.input.title}</Prose>
      </Section>
      {running(t) && (
        <Callout
          tone="active"
          title={t.state === 'queued' ? '実行待ちです' : nameOf(WORKING, t.stage, '処理を進めています')}
        >
          <Prose>進行状況は自動で更新されます。画面を閉じても処理は続きます。</Prose>
        </Callout>
      )}
    </>
  );
}

function criteriaOf(view: DetailView): readonly string[] {
  return list(view.criteria ?? view.task.brief?.criteria ?? view.task.input.criteria);
}

function Criteria({ view }: { view: DetailView }) {
  const values = criteriaOf(view);
  const changes = [...list(view.task.amendments)].reverse();
  if (!values.length) return null;
  return (
    <Section title="受け入れ条件" count={values.length}>
      <Bullets items={values} ordered />
      {changes.length > 0 && (
        <div className="mt-3">
          <Fold summary={`条件の変更履歴 · ${changes.length} 件`}>
            {changes.map((change) => (
              <div key={change.revision}>
                <Subheading>
                  条件 {change.number} · r{change.revision}
                </Subheading>
                <Facts
                  rows={
                    change.before
                      ? [
                          ['変更前', change.before],
                          ['変更後', change.after],
                        ]
                      : [['追加', change.after]]
                  }
                />
              </div>
            ))}
          </Fold>
        </div>
      )}
    </Section>
  );
}

// 承認前と実装中の方針。差分ができた後は、下の「承認した要件・設計」にまとめる。
function Approach({ task: t, brief }: { task: TaskView; brief: BriefView }) {
  const parts = t.work_order ? undefined : t.parts;
  const saved = list(parts).filter((part) => part.id).length;
  const heading = list(t.schedules).length
    ? '承認時の方針'
    : !brief.parallel
      ? '変更方針'
      : parts
        ? `分担 ${saved} / ${list(parts).length} 件を保存`
        : '分担する作業';
  return (
    <>
      <Section title={heading}>
        <Bullets
          items={list(brief.approach).map(
            (item, index) => (list(parts)[index]?.id ? '保存済み · ' : '') + item,
          )}
        />
        {brief.parallel && t.state === 'proposal' && (
          <Hint>
            方針ごとに同じ基準版から着手し、統合した差分をまとめて検証します。承認前に一括実装へ変更できます。
          </Hint>
        )}
      </Section>
      {list(brief.excludes).length > 0 && (
        <Section title="対象外">
          <Bullets items={brief.excludes} />
        </Section>
      )}
    </>
  );
}

function Schedule({ task: t }: { task: TaskView }) {
  const schedule = list(t.schedules).at(-1)?.schedule;
  const groups = list(schedule?.groups);
  if (!schedule || !groups.length) return null;
  const active = t.work_order?.group;
  return (
    <Fold
      open={Boolean(active)}
      summary={active ? `分担の見直し · ${active} / ${groups.length} 組目（未検証）` : '分担の見直し'}
    >
      <Prose>{schedule.reason}</Prose>
      {groups.map((group, index) => (
        <div key={`${index}:${group.join()}`}>
          <Subheading>
            順序 {index + 1}
            {group.length > 1 ? ' · 並行' : ''}
          </Subheading>
          <Bullets
            items={group.map(
              (item, position) =>
                (active === index + 1 && list(t.parts)[position]?.id ? '保存済み · ' : '') + item,
            )}
          />
        </div>
      ))}
    </Fold>
  );
}

function ProposalBasis({ view }: { view: DetailView }) {
  const evidence = list(view.task.proposal_evidence);
  if (!evidence.length) return null;
  const criteria = criteriaOf(view);
  // 承認時の編集で番号が変わるため、条件は番号ではなく本文で照合する。
  const labelOf = ({ condition }: CitationView) => {
    if (!condition) return '提案全体';
    const index = criteria.indexOf(condition);
    return index < 0 ? `提案時のみ　${condition}` : `条件 ${index + 1}　${condition}`;
  };
  return (
    <Fold summary={`提案の根拠 · ${evidence.length} 件`}>
      <Citations source={view.task.input} items={evidence} labelOf={labelOf} />
    </Fold>
  );
}

function Guidance({ view }: { view: DetailView }) {
  const { exchange, task: t } = view;
  const paths = list(t.revision_paths);
  // 直近の修正依頼と同じ文は、上の「修正の確認」に出ている。
  const repeated = exchange?.asked.detail.endsWith(t.guidance ?? '') ?? false;
  if ((!t.guidance && !paths.length) || repeated) return null;
  return (
    <Section title="直近の補足">
      {t.guidance && <Prose>{t.guidance}</Prose>}
      {paths.length > 0 && <Prose>修正先　{paths.join('、')}</Prose>}
    </Section>
  );
}

function Background({ view }: { view: DetailView }) {
  const { task: t } = view;
  return (
    <Section title="経緯と資料">
      <TestEdits view={view} />
      <Schedule task={t} />
      <ProposalBasis view={view} />
      <Answers title="確認事項と回答" rows={answerRows(t)} />
      {(t.brief || t.candidate) && (
        <Fold summary="元の依頼">
          <Subheading>{t.input.title}</Subheading>
          {t.input.request && <Prose>{t.input.request}</Prose>}
        </Fold>
      )}
      {t.candidate && t.brief && (
        <Fold summary="承認した要件・設計">
          <BriefBody brief={t.brief} />
        </Fold>
      )}
      {!needsPreparation(t) && <Preparation task={t} />}
    </Section>
  );
}

function hasBackground(view: DetailView): boolean {
  const { task: t } = view;
  return Boolean(
    t.brief ||
    t.candidate ||
    list(view.test_edits).length ||
    list(t.schedules).length ||
    list(t.proposal_evidence).length ||
    answerRows(t).length ||
    (t.environment && !needsPreparation(t)),
  );
}

function Progress({ view }: { view: DetailView }) {
  const { task: t } = view;
  return (
    <>
      {needsPreparation(t) && <Preparation task={t} />}
      {t.candidate ? (
        <ChangeSummary view={view} />
      ) : t.brief ? (
        <Purpose task={t} brief={t.brief} />
      ) : (
        <Request task={t} />
      )}
      <Criteria view={view} />
      {t.brief && !t.candidate && <Approach task={t} brief={t.brief} />}
      {t.candidate && <EvidenceSummary view={view} />}
      <Guidance view={view} />
      {hasBackground(view) && <Background view={view} />}
      {t.demo && <Hint>デモでは実装・レビューの応答を再現し、検証コマンドと差分検査を実行します。</Hint>}
    </>
  );
}

export function Overview({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const { artifact } = view;
  return (
    <>
      <Notices view={view} />
      <PullPanel view={view} />
      <Unmet task={view.task} />
      <SourceNotice view={view} />
      <Origins from={view.task.input.from} />
      {view.decision_notice && <Hint>{view.decision_notice}</Hint>}
      {artifact ? (
        <>
          <ArtifactBody artifact={artifact} />
          {artifact.content.page && (
            <p className="py-3">
              <TextButton onClick={() => openTab('resources')}>関連情報で公開先と反映結果を確認する</TextButton>
            </p>
          )}
        </>
      ) : (
        <Progress view={view} />
      )}
      <UnmetAnswers task={view.task} />
      <Outputs view={view} />
      <FixedContent task={view.task} />
    </>
  );
}
