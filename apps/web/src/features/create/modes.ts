// 依頼の種類。値は API に送るので変えず、名前と説明だけを、引いた時の言語で読む。
import { names, text } from '@/lib/locale';
import type { Catalog, TaskMode } from '@/lib/types';
import type { Plan } from './draft';

export const questions: TaskMode[] = ['ask', 'research', 'epic', 'research-epic', 'page', 'inspect'];
export const development: TaskMode[] = ['plan', 'quick', 'auto'];

export const modeLabels = names<TaskMode>({
  ask: text('依頼文から自動で選ぶ', 'Choose automatically from the request'),
  research: text('調査のみ', 'Research only'),
  epic: text('エピックの起案', 'Epic draft'),
  'research-epic': text('調査とエピックの起案', 'Research and epic draft'),
  page: text('利用者向けページの下書き', 'User-facing page draft'),
  inspect: text('依存関係・設定の点検', 'Dependency and configuration check'),
  plan: text('開発 · 提案を先に承認', 'Development · approve the plan first'),
  quick: text('開発 · 直接実装（条件が必要）', 'Development · direct implementation (criteria required)'),
  auto: text('開発 · 条件があれば直接実装', 'Development · direct implementation if criteria are given'),
  prepare: text('作業環境を事前に確認', 'Environment check in advance'),
});

export const modeNotes = names<TaskMode>({
  prepare: text(
    '未変更の版で環境を準備し、検証結果を保存します。コードを変更せず、AI も呼び出しません。',
    'Prepares the environment with the unchanged version and saves the verification result. No code is changed and no AI is called.',
  ),
  ask: text(
    '調査・企画・下書き・点検は成果を返して終了します。開発は提案への承認後に始まります。',
    'Research, planning, drafts, and checks end when the result arrives. Development starts after you approve the plan.',
  ),
  research: text(
    '根拠と未確認事項を含む回答を返します。',
    'Returns an answer that includes the evidence and what is still unverified.',
  ),
  epic: text('エピックを下書きします。チケットは発行しません。', 'Drafts an epic. No tickets are created.'),
  'research-epic': text(
    '調査結果と、それに基づく企画を一度に返します。',
    'Returns research findings and an epic based on them at the same time.',
  ),
  inspect: text(
    '登録された検査だけを実行します。AI は呼び出さず、変更も行いません。',
    'Runs only the registered checks. No AI is called and nothing is changed.',
  ),
  page: text(
    '利用者が読むページを下書きします。外部への反映は別の操作です。',
    'Drafts a page for users to read. Publishing it is a separate action.',
  ),
  plan: text(
    '要件と設計を確認してから実装を始めます。',
    'Implementation starts after you review the requirements and design.',
  ),
  quick: text(
    '受け入れ条件に沿って、すぐに実装を始めます。',
    'Implementation starts right away, following the acceptance criteria.',
  ),
  auto: text(
    '条件があれば直接実装し、空欄なら要件と設計を提案します。',
    'Implements directly if criteria are given. If they are blank, proposes requirements and a design.',
  ),
});

type Kind = Pick<Plan, 'mode' | 'preparing'>;

export const callsAgent = (plan: Kind): boolean => !plan.preparing && plan.mode !== 'inspect';

/**
 * 候補が複数残ったときに、AI が選ぶ依頼か。サーバーは、統括のない構成と、AI を呼び出さない点検と事前確認では、
 * 選ぶ工程を設けない。適合を調べた結果で決め、それでも決まらないときだけ登録の順に従う。
 */
export const delegates = ({ orchestrator }: Pick<Catalog, 'orchestrator'>, plan: Kind): boolean =>
  Boolean(orchestrator) && callsAgent(plan);

/** 受付後にコードを変え得る種類か。登録したプロジェクトの相談は提案までで終わるので、含めない。 */
export const changesCode = (plan: Plan): boolean =>
  development.includes(plan.mode) || (plan.mode === 'ask' && !plan.registered && !plan.notes);
