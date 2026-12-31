'use client';

import { say } from '@/lib/locale';
import { Citations } from './artifact';
import { list } from './model';
import { Bullets, Facts, Fold, Hint, Prose, Section, Subheading } from './parts';
import type { BriefView, CitationView, DetailView, TaskView } from './types';

function criteriaOf(view: DetailView): readonly string[] {
  return list(view.criteria ?? view.task.brief?.criteria ?? view.task.input.criteria);
}

export function Criteria({
  view,
  title = say('受け入れ条件', 'Acceptance criteria'),
}: {
  view: DetailView;
  title?: string;
}) {
  const values = criteriaOf(view);
  const changes = [...list(view.task.amendments)].reverse();
  if (!values.length) return null;
  return (
    <Section title={title} count={values.length}>
      <Bullets items={values} ordered />
      {changes.length > 0 && (
        <div className="mt-3">
          <Fold
            summary={say(
              `条件の変更履歴 · ${changes.length} 件`,
              `History of criteria changes · ${changes.length}`,
            )}
          >
            {changes.map((change) => (
              <div key={change.revision}>
                <Subheading>
                  {say(`条件 ${change.number}`, `Criterion ${change.number}`)} · r{change.revision}
                </Subheading>
                <Facts
                  rows={
                    change.before
                      ? [
                          [say('変更前', 'Before'), change.before],
                          [say('変更後', 'After'), change.after],
                        ]
                      : [[say('追加', 'Added'), change.after]]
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
  const total = list(parts).length;
  const saved = list(parts).filter((part) => part.id).length;
  const heading = list(t.schedules).length
    ? say('承認時の方針', 'Approach when approved')
    : !brief.parallel
      ? say('進め方', 'Approach')
      : parts
        ? say(`分担 ${saved} / ${total} 件を保存`, `Assigned parts · ${saved} of ${total} saved`)
        : say('分担する作業', 'Work assignments');
  if (!list(brief.approach).length) return null;
  return (
    <>
      <Subheading>{heading}</Subheading>
      <Bullets
        items={list(brief.approach).map(
          (item, index) => (list(parts)[index]?.id ? say('保存済み · ', 'Saved · ') : '') + item,
        )}
      />
      {brief.parallel && t.state === 'proposal' && (
        <Hint>
          {say(
            '方針ごとに同じ基準版から着手し、統合した差分をまとめて検証します。承認前に一括実装へ変更できます。',
            'Each item starts from the same base version, and the combined changes are verified together. Before approving, you can switch to implementing everything as one piece of work.',
          )}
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
    if (!condition) return say('提案全体', 'Whole plan');
    const index = criteria.indexOf(condition);
    return index < 0
      ? say(`提案時のみ　${condition}`, `Only in the original plan · ${condition}`)
      : say(`条件 ${index + 1}　${condition}`, `Criterion ${index + 1} · ${condition}`);
  };
  return (
    <Fold summary={say(`提案の根拠 · ${evidence.length} 件`, `Basis for the plan · ${evidence.length}`)}>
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
      <Section title={former ? say('前回の提案', 'Previous plan') : say('変えること', 'What will change')}>
        <Prose>{brief.goal}</Prose>
        <Approach task={t} brief={brief} />
      </Section>
      <Section title={say('変えないこと（対象外）', 'What will not change (out of scope)')}>
        {list(brief.excludes).length > 0 ? (
          <Bullets items={brief.excludes} />
        ) : (
          <Hint>
            {say('提案に、対象外の記載はありません。', 'The plan does not list anything as out of scope.')}
          </Hint>
        )}
      </Section>
      <Criteria
        view={view}
        title={say('確かめること（受け入れ条件）', 'What will be checked (acceptance criteria)')}
      />
      <ProposalBasis view={view} />
    </>
  );
}
