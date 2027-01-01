'use client';

import type { ReactNode } from 'react';
import { isHeld } from '@/features/actions/available';
import { amount } from '@/features/actions/labels';
import { say } from '@/lib/locale';
import { pullPhase } from '@/lib/publication';
import type { Catalog } from '@/lib/types';
import { ArtifactBody, BriefBody, Origins } from './artifact';
import { Reconsideration, TestEdits, Withdrawals } from './cautions';
import { authNotice } from './cost';
import { DiffStats } from './diff-view';
import { CheckLog, EvidenceSummary } from './evidence';
import { attention, decisionLead, outcomes } from './focus';
import {
  type AnswerRow,
  answerRows,
  environmentOf,
  exchangeNote,
  type Fact,
  followUpFacts,
  joined,
  list,
  type Notice,
  preparationNote,
  preparing,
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
import { Working } from './progress';
import { Criteria, Proposal, ProposalBasis } from './proposal';
import { PullDetails, PullLead } from './pull-lead';
import { type PullNotice, pullNotice } from './pull-notice';
import { pullProof } from './pull-proof';
import { leadsWithReply } from './pull-reply';
import { PullPanel } from './pull-view';
import { Outputs, PageRoute, ResultBar, SourceNotice } from './sources';
import type { DetailView, PreparationView, TaskView } from './types';

/** 止まった理由か質問、続けて、今決めること。どちらもなければ何も出さない。 */
function Focus({ view, notice }: { view: DetailView; notice: Notice | null }) {
  const { openTab } = useNavigation();
  const { task: t } = view;
  const lead = decisionLead(view);
  const label = notice?.evidence;
  return (
    <>
      {notice && (
        <Callout tone="attention" title={notice.title}>
          <Prose>{notice.body}</Prose>
          {label && <TextButton onClick={() => openTab('evidence')}>{label}</TextButton>}
        </Callout>
      )}
      {lead && (
        <Callout tone={lead.held ? 'hold' : 'attention'} title={lead.title}>
          <Prose>{lead.body}</Prose>
        </Callout>
      )}
      {t.state === 'proposal' && t.brief?.question && (
        <Callout tone="attention" title={say('確認したいこと', 'Question for you')}>
          <Prose>{t.brief.question}</Prose>
        </Callout>
      )}
    </>
  );
}

function Warnings({ view, pulled }: { view: DetailView; pulled: boolean }) {
  const { openTab } = useNavigation();
  const { task: t } = view;
  const login = authNotice(view);
  return (
    <>
      <SourceNotice view={view} />
      {t.page_pending && (
        <Callout
          tone="hold"
          title={say('ページへの反映結果が未確認です', 'The page update has not been confirmed')}
        >
          <Prose>
            {say(
              `「${t.page_pending.target}」の反映結果を照合してください。`,
              `Verify whether “${t.page_pending.target}” was updated.`,
            )}
          </Prose>
          <TextButton onClick={() => openTab('resources')}>
            {say('関連情報で照合する', 'Verify under “Related information”')}
          </TextButton>
        </Callout>
      )}
      {login && (
        <Callout tone="hold" title={login.title}>
          <Prose>{login.body}</Prose>
          <TextButton onClick={() => openTab('history')}>
            {say('履歴で担当と費用を見る', 'View agents and costs in History')}
          </TextButton>
        </Callout>
      )}
      <Reconsideration view={view} />
      <Withdrawals view={view} />
      {!pulled && t.published_url && (
        <Callout
          tone={isHeld(view) ? 'hold' : 'good'}
          title={say('ドラフト PR を作成しました', 'Draft PR created')}
        >
          <Prose>
            {isHeld(view)
              ? say(
                  '引き継ぎの停止か、参照元の警告があります。解消するまで、PR をマージしないでください。',
                  'Sharing is stopped, or there is a warning about the sources. Do not merge the PR until this is resolved.',
                )
              : say(
                  '変更の確認とマージは GitHub で行えます。',
                  'You can review and merge the changes on GitHub.',
                )}
          </Prose>
          <GitHubLink url={t.published_url} label={say('PR を開く', 'Open PR')} />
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
    <Section title={say('未実施の作業', 'Work not done')} count={items.length}>
      <ol>
        {items.map(({ done, feature, reason, remaining }, index) => (
          <li key={index}>
            <Subheading>
              {index + 1}. {feature}
            </Subheading>
            <Facts
              rows={[
                [say('残る作業', 'Remaining work'), remaining],
                [say('必要な理由', 'Why it is needed'), reason],
              ]}
            />
            {done && (
              <Fold summary={say('ここまでに分かったこと（未検証）', 'Found so far (not verified)')}>
                <Prose>{done}</Prose>
              </Fold>
            )}
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** 選べる判断の違い。名前だけでは、どこからやり直すのかが分からない。 */
function Outcomes({ rows }: { rows: readonly Fact[] }) {
  if (!rows.length) return null;
  return (
    <Section title={say('選んだ後に進む先', 'What happens after you choose')}>
      <Facts rows={rows} />
    </Section>
  );
}

/** 冒頭だけを開いて示す長さ。超えた依頼は、全文を畳んで続ける。 */
const PREMISE = 400;

/** 質問に答えるための前提。書いた人の文を変えずに示す。 */
function Premise({ task: t }: { task: TaskView }) {
  const text = t.input.request || t.input.title;
  const letters = Array.from(text);
  const long = letters.length > PREMISE;
  return (
    <Section title={say('依頼の前提', 'What was requested')}>
      <Prose>{long ? `${letters.slice(0, PREMISE).join('')}…` : text}</Prose>
      {long && (
        <Fold summary={say('依頼の全文', 'Full request')}>
          <Prose>{text}</Prose>
        </Fold>
      )}
    </Section>
  );
}

function Answers({ title, rows }: { title: string; rows: readonly AnswerRow[] }) {
  return (
    <Fold summary={say(`${title} · ${rows.length} 件`, `${title} · ${rows.length}`)}>
      {rows.map(({ label, answer }, index) => (
        <div key={index}>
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
      <Answers title={say('未実施の作業への回答', 'Answers about work not done')} rows={rows} />
    </div>
  );
}

/** 作業環境の見出し。候補から選ぶ間と、選べずに止まった後は、候補の名前を決まったもののように示さない。 */
function preparationTitle(t: TaskView, { baseline, checking, name }: PreparationView): string {
  if (t.stage === 'choose')
    return ['queued', 'running'].includes(t.state)
      ? say('AI が作業環境を選択中 · 未決定', 'AI is choosing an environment · not decided yet')
      : say('作業環境は未決定', 'Environment not decided');
  const state = baseline
    ? baseline.passed
      ? say('変更前の検証に合格', 'Pre-change verification passed')
      : say('変更前の検証に失敗あり', 'Pre-change verification had failures')
    : checking
      ? say('変更前の検証を準備中', 'Preparing pre-change verification')
      : say('作業環境（変更前の検証は未実施）', 'Environment (pre-change verification not run)');
  return `${state} · ${name || say('未選択', 'Not selected')}`;
}

function Preparation({ task: t }: { task: TaskView }) {
  const environment = environmentOf(t);
  if (!environment) return null;
  const { baseline, survey } = environment;
  const method = selectionMethod(environment);
  const compared = selectionFacts(environment);
  const image = environment.resolved?.reference || environment.image;
  const files = survey?.files ?? 0;
  const tests = survey?.tests ?? 0;
  const ci = list(survey?.ci).length;
  const formatted = list(environment.formatting).reduce((total, item) => total + item.count, 0);
  return (
    <Fold open={needsPreparation(t)} summary={preparationTitle(t, environment)}>
      <Facts
        rows={[
          ...(method ? [[say('選び方', 'How it was chosen'), method] as const] : []),
          [
            environment.name ? say('選んだ理由', 'Why it was chosen') : say('選択の状況', 'Selection status'),
            environment.reason,
          ],
          [
            say('リポジトリ', 'Repository contents'),
            joined([
              ...list(survey?.languages),
              say(`${files} ファイル`, amount(files, 'file')),
              say(`${tests} テストファイル候補`, amount(tests, 'possible test file')),
              say(`${ci} 本の CI 定義`, amount(ci, 'CI definition')),
            ]),
          ],
          ...(image ? [[say('イメージ', 'Image'), image] as const] : []),
        ]}
      />
      {compared.length > 0 && (
        <Fold open={!environment.name} summary={say('候補を比べた根拠', 'How the candidates were compared')}>
          <Facts rows={compared} />
        </Fold>
      )}
      {environment.resolved && (
        <p>
          <Code>{environment.image}</Code>
        </p>
      )}
      {formatted > 0 && (
        <Prose>
          {say(
            `実装後の書式調整 · Biome で延べ ${formatted} ファイルを整形しました。`,
            `Formatting after implementation · Biome formatted ${amount(formatted, 'file')}, counting repeats.`,
          )}
        </Prose>
      )}
      {baseline && baseline.owner !== t.id && (
        <p className="text-sm">
          {say('検証記録を再利用', 'Reused a verification record')} · <Code>{baseline.owner}</Code>
        </p>
      )}
      {baseline && !baseline.passed && (
        <Prose>{say('実装後は全検証の合格が必要です。', 'After implementation, every check must pass.')}</Prose>
      )}
      {list(baseline?.checks).map((check, index) => (
        <CheckLog key={`${index}:${list(check.command).join(' ')}`} check={check} />
      ))}
    </Fold>
  );
}

function needsPreparation(t: TaskView): boolean {
  const undecided = t.stage === 'choose' && t.state === 'blocked';
  return preparing(t) || t.environment?.baseline?.passed === false || undecided;
}

/**
 * pull は、PR の案内の下に置くときの案内。GitHub の投稿と紛れない見出しにし、PR に入った記録のない版を区別する。
 * replied なら、返答までの行を減らし、案内から外した続け方と、履歴への入口を後に置く。
 */
function ChangeSummary({
  view,
  pull = null,
  replied = false,
}: {
  view: DetailView;
  pull?: PullNotice | null;
  replied?: boolean;
}) {
  const { openTab } = useNavigation();
  const onPull = pull !== null;
  const { exchange, revised, task: t } = view;
  const { candidate } = t;
  if (!candidate) return null;
  const paths = list(candidate.paths);
  const past = (
    <TextButton onClick={() => openTab('history')}>
      {say('履歴でこれまでのやり取りを見る', 'View the full exchange in History')}
    </TextButton>
  );
  // 直している間は、発行済みの版の差分が残っていることがあるので、検証を終えた版についてだけ書く。
  const unissued = onPull && pullPhase(t) !== null && t.pr_head === undefined;
  return (
    <>
      {exchange && (
        <Section
          title={
            onPull
              ? say('Sacty への指摘と返答', 'Change requests to Sacty and replies')
              : say('修正の確認', 'Review of requested changes')
          }
          aside={!replied && past}
        >
          <Facts rows={followUpFacts(view, replied)} />
          <Hint>{exchangeNote(exchange)}</Hint>
          {replied && <div className="mt-2">{past}</div>}
        </Section>
      )}
      {/* 修正が済んだ後に別の作業を始めると、指摘は並べない。読む場所だけを残す。 */}
      <Section
        title={
          exchange
            ? say('今の版の変更', 'Changes in the current version')
            : say('変更の概要', 'Summary of changes')
        }
        aside={!exchange && revised && past}
      >
        {/* 返答で作られた版の報告は、上に示した最新の返答と同じ文になる。 */}
        {exchange?.latest?.kind !== 'candidate' && (
          <>
            <p className="mb-1 text-xs text-muted-foreground">
              {say(
                '実装担当の報告（この版の作成時）',
                'Report from the implementing agent (when this version was created)',
              )}
            </p>
            <Prose>{candidate.summary}</Prose>
          </>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-y border-border py-2.5 text-sm">
          <span>{say(`${paths.length} ファイル`, amount(paths.length, 'file'))}</span>
          <DiffStats added={candidate.added} deleted={candidate.deleted} />
          <span className="min-w-0 flex-1 basis-40">
            <Code>
              {paths[0]}
              {paths.length > 1 ? say(' ほか', ` and ${paths.length - 1} more`) : ''}
            </Code>
          </span>
          <TextButton onClick={() => openTab('diff')}>{say('差分を見る', 'View diff')}</TextButton>
        </div>
        {unissued && (
          <Hint>
            {say(
              'この版が PR に入った記録はありません。',
              'There is no record that this version was added to the PR.',
            )}
          </Hint>
        )}
        {candidate.size_notice && <Hint>{candidate.size_notice}</Hint>}
        {replied && pull && <PullDetails pull={pull} />}
      </Section>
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
      summary={
        active
          ? say(
              `分担の見直し · ${active} / ${groups.length} 組目（未検証）`,
              `Work reassignment · group ${active} of ${groups.length} (not verified)`,
            )
          : say('分担の見直し', 'Work reassignment')
      }
    >
      <Prose>{schedule.reason}</Prose>
      {groups.map((group, index) => (
        <div key={`${index}:${group.join()}`}>
          <Subheading>
            {say(`順序 ${index + 1}`, `Step ${index + 1}`)}
            {group.length > 1 ? say(' · 並行', ' · in parallel') : ''}
          </Subheading>
          <Bullets
            items={group.map((item, position) => {
              const saved = active === index + 1 && list(t.parts)[position]?.id;
              return (saved ? say('保存済み · ', 'Saved · ') : '') + item;
            })}
          />
        </div>
      ))}
    </Fold>
  );
}

function Guidance({ view }: { view: DetailView }) {
  const { exchange, task: t } = view;
  const paths = list(t.revision_paths);
  // 直近の修正依頼と同じ文は、上の指摘と返答に出ている。
  const repeated = exchange?.asked.detail.endsWith(t.guidance ?? '') ?? false;
  if ((!t.guidance && !paths.length) || repeated) return null;
  return (
    <Section title={say('直近の補足', 'Latest note')}>
      {t.guidance && <Prose>{t.guidance}</Prose>}
      {paths.length > 0 && (
        <Prose>{say(`修正先　${joined(paths)}`, `Files to change: ${joined(paths)}`)}</Prose>
      )}
    </Section>
  );
}

/** premised は、元の依頼を「依頼の前提」に出したか。同じ原文を 2 度は示さない。 */
function Background({ view, premised }: { view: DetailView; premised: boolean }) {
  const { task: t } = view;
  const answers = answerRows(t);
  const items = [
    list(view.test_edits).length > 0 && <TestEdits key="edits" view={view} />,
    list(t.schedules).length > 0 && <Schedule key="schedule" task={t} />,
    // 差分ができる前の提案では、根拠を提案のすぐ下に出している。
    (t.candidate || !t.brief) && list(t.proposal_evidence).length > 0 && (
      <ProposalBasis key="basis" view={view} />
    ),
    answers.length > 0 && (
      <Answers key="answers" title={say('確認事項と回答', 'Questions and answers')} rows={answers} />
    ),
    (t.brief || t.candidate) && !premised && (
      <Fold key="request" summary={say('元の依頼', 'Original request')}>
        <Subheading>{t.input.title}</Subheading>
        {t.input.request && <Prose>{t.input.request}</Prose>}
      </Fold>
    ),
    t.candidate && t.brief && (
      <Fold key="brief" summary={say('承認した要件・設計', 'Approved requirements and design')}>
        <BriefBody brief={t.brief} />
      </Fold>
    ),
    t.environment && !needsPreparation(t) && <Preparation key="environment" task={t} />,
  ].filter(Boolean);
  return items.length > 0 && <Section title={say('経緯と資料', 'Background and materials')}>{items}</Section>;
}

/** 「指摘と動作の確認」に出した比較と注意を除く。同じ表と文を、検証の要約で二度読ませない。 */
function unrepeated(view: DetailView): DetailView {
  const proof = pullProof(view);
  if (!proof) return view;
  const { task: t } = view;
  const behavior = proof.operation ? undefined : t.behavior;
  return { ...view, comparisons: undefined, task: { ...t, behavior, check_notes: undefined } };
}

/**
 * 成果が届く前の本文。差分があれば変更、なければ提案、どちらもなければ依頼そのものを示す。
 * onPull は、変更を PR の案内の下に出したか。
 */
function Work({ view, premised, onPull }: { view: DetailView; premised: boolean; onPull: boolean }) {
  const { task: t } = view;
  return (
    <>
      {preparing(t) && (
        <Section title={say('作業環境の確認', 'Environment check')}>
          <Prose>{preparationNote(t)}</Prose>
        </Section>
      )}
      {needsPreparation(t) && <Preparation task={t} />}
      {t.candidate ? (
        <>
          {!onPull && <ChangeSummary view={view} />}
          <Criteria view={view} />
          <EvidenceSummary view={onPull ? unrepeated(view) : view} />
        </>
      ) : t.brief ? (
        <Proposal view={view} brief={t.brief} />
      ) : (
        <>
          {!premised && (
            <Section title={say('依頼内容', 'Request')}>
              <Prose>{t.input.request || t.input.title}</Prose>
            </Section>
          )}
          <Criteria view={view} />
        </>
      )}
      <Guidance view={view} />
    </>
  );
}

export interface OverviewProps {
  development?: ReactNode;
  view: DetailView;
  catalog: Catalog;
  onNew: (refs?: string[], mode?: 'plan') => void;
}

/**
 * 今決めること、必要な警告、本文、選んだ後の進み先、経緯の順に示す。
 * PR で承認する依頼では、確認の要点、指摘と返答、変更、動作の根拠を、レビューと投稿の詳細より先に示す。
 * 人の修正依頼に答えた版では、先に読む注意が残っていなければ、指摘と返答、変更を、確認の要点より前に置く。
 */
export function Overview({ view, catalog, onNew, development }: OverviewProps) {
  const { artifact, task: t } = view;
  const notice = attention(view);
  const pull = pullNotice(view);
  const premised = Boolean(notice?.question);
  const onPull = pull !== null && !pull.ahead && !artifact;
  const replied = onPull && leadsWithReply(view);
  const choices = <Outcomes rows={outcomes(view)} />;
  return (
    <>
      <Focus view={view} notice={notice} />
      {pull && !pull.ahead && <PullLead view={view} pull={pull} replied={replied} />}
      <Warnings view={view} pulled={pull !== null} />
      <Unmet task={t} />
      {premised && <Premise task={t} />}
      {/* 止まっているときは、本文を読む前に、進め方の違いを示す。 */}
      {notice && choices}
      <Working task={t} />
      {view.decision_notice && <Hint>{view.decision_notice}</Hint>}
      <PullPanel view={view} replied={replied}>
        {onPull && <ChangeSummary view={view} pull={pull} replied={replied} />}
      </PullPanel>
      {artifact ? (
        <>
          <ResultBar view={view} artifact={artifact} catalog={catalog} onNew={onNew} />
          <ArtifactBody artifact={artifact} />
          {artifact.content.page && <PageRoute view={view} catalog={catalog} />}
        </>
      ) : (
        <Work view={view} premised={premised} onPull={onPull} />
      )}
      {development}
      {!notice && choices}
      {pull?.ahead && (
        <Section title={pull.title}>
          <Prose>{pull.body}</Prose>
          <PullDetails pull={pull} />
        </Section>
      )}
      <Origins from={t.input.from} />
      {!artifact && <Background view={view} premised={premised} />}
      <UnmetAnswers task={t} />
      <Outputs view={view} />
      {!artifact && t.demo && (
        <Hint>
          {say(
            'デモでは実装・レビューの応答を再現し、検証コマンドと差分検査を実行します。',
            'In the demo, implementation and review responses are simulated. The check commands and diff checks really run.',
          )}
        </Hint>
      )}
    </>
  );
}
