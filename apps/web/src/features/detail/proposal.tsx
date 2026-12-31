'use client';

import { Citations } from './artifact';
import { list } from './model';
import { Bullets, Facts, Fold, Hint, Prose, Section, Subheading } from './parts';
import type { BriefView, CitationView, DetailView, TaskView } from './types';

function criteriaOf(view: DetailView): readonly string[] {
  return list(view.criteria ?? view.task.brief?.criteria ?? view.task.input.criteria);
}

export function Criteria({ view, title = '受け入れ条件' }: { view: DetailView; title?: string }) {
  const values = criteriaOf(view);
  const changes = [...list(view.task.amendments)].reverse();
  if (!values.length) return null;
  return (
    <Section title={title} count={values.length}>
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

function Approach({ task: t, brief }: { task: TaskView; brief: BriefView }) {
  const parts = t.work_order ? undefined : t.parts;
  const saved = list(parts).filter((part) => part.id).length;
  const heading = list(t.schedules).length
    ? '承認時の方針'
    : !brief.parallel
      ? '進め方'
      : parts
        ? `分担 ${saved} / ${list(parts).length} 件を保存`
        : '分担する作業';
  if (!list(brief.approach).length) return null;
  return (
    <>
      <Subheading>{heading}</Subheading>
      <Bullets
        items={list(brief.approach).map((item, index) => (list(parts)[index]?.id ? '保存済み · ' : '') + item)}
      />
      {brief.parallel && t.state === 'proposal' && (
        <Hint>
          方針ごとに同じ基準版から着手し、統合した差分をまとめて検証します。承認前に一括実装へ変更できます。
        </Hint>
      )}
    </>
  );
}

export function ProposalBasis({ view }: { view: DetailView }) {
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

/** 差分ができる前の提案。変えること、変えないこと、確かめることの順に、短く読めるようにする。 */
export function Proposal({ view, brief }: { view: DetailView; brief: BriefView }) {
  const { task: t } = view;
  const former = t.stage === 'plan' && t.state !== 'proposal';
  return (
    <>
      <Section title={former ? '前回の提案' : '変えること'}>
        <Prose>{brief.goal}</Prose>
        <Approach task={t} brief={brief} />
      </Section>
      <Section title="変えないこと（対象外）">
        {list(brief.excludes).length > 0 ? (
          <Bullets items={brief.excludes} />
        ) : (
          <Hint>提案に、対象外の記載はありません。</Hint>
        )}
      </Section>
      <Criteria view={view} title="確かめること（受け入れ条件）" />
      <ProposalBasis view={view} />
    </>
  );
}
