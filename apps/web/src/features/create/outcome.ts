// 依頼を始めると、何を読み、どこへ書き込み、何が届くか。受付の規則はサーバーが決め、ここでは送る前に説明する。
import type { Catalog, CatalogProject, TaskMode } from '@/lib/types';
import { callsAgent, changesCode, type Draft, type Plan } from './draft';
import { shortPaths } from './registered';

export interface Outcome {
  reading: string;
  /** 送信先の名前もデモの説明も出せないときの、AI への送信の説明。 */
  unsent: string;
  /** PR を自動で作らないときの、書き込みの説明。 */
  writing: string;
  receiving: string;
}

/** プロジェクトの今の内容が分からない間は、推測で説明せずに null を返す。 */
export function outcomeOf(catalog: Catalog, draft: Draft, plan: Plan): Outcome | null {
  if (!plan.project || (plan.registered && !plan.registered.preview)) return null;
  return {
    reading: readingNote(catalog, draft, plan),
    unsent: unsentNote(catalog, plan),
    writing: changesCode(plan)
      ? '自動では書き込みません。コードを変更した場合は、検証に合格した差分を Sacty で確認して承認します。'
      : 'ありません。コードも GitHub も変更しません。',
    receiving: receivingNote(plan),
  };
}

const range = (paths: string[]): string => `（${paths.length ? shortPaths(paths) : 'リポジトリ全体'}）`;

/** 読み取るコード。読まないときは空文字列。PR の作成先があっても、サービス側の Git を読むなら、そう示す。 */
function codeOf(catalog: Catalog, { notes, project, registered }: Plan): string {
  if (notes) return '';
  if (registered) {
    const { local, sources, target } = registered;
    if (!target) return '作業対象のソース（対象はまだ未定）';
    return `${local ? 'サービス側のローカル Git にある' : ''}作業対象 ${target} のソース${range(sources)}`;
  }
  const p: CatalogProject | undefined = catalog.projects[project];
  const place = p?.source === 'github' ? `GitHub の ${p.github} ` : 'サービス側のローカル Git ';
  return `${place}のソース${range(p?.source_paths ?? [])}`;
}

function readingNote(catalog: Catalog, { refs }: Draft, plan: Plan): string {
  const code = codeOf(catalog, plan);
  if (plan.preparing) return `変更前の${code}だけを使います。依頼文と過去の成果は使いません。`;
  const texts = [plan.issue ? 'Issue の内容' : '依頼文', '規約・資料'];
  if (catalog.orchestrator && refs.length) texts.push(`参照する成果 ${refs.length} 件`);
  const text = texts.join('、');
  return code ? `${text}と、${code}を使います。` : `${text}だけを使います。コードは取得しません。`;
}

function unsentNote(catalog: Catalog, plan: Plan): string {
  if (!callsAgent(plan)) return 'AI は呼び出しません。';
  const recipients = plan.registered ? plan.registered.recipients : catalog.recipients;
  return recipients
    ? '接続済みの AI がないか、すべてデモ応答です。'
    : '送信先の AI を確認できません。運用者に確認してください。';
}

const received: Record<Exclude<TaskMode, 'ask'>, string> = {
  research: '調査結果。根拠と未確認の点も分かります。',
  epic: 'エピックの下書き。',
  'research-epic': '調査結果と、エピックの下書き。',
  page: '利用者向けページの下書き。',
  inspect: '点検の結果。',
  plan: '実装前の提案。承認するまで実装は始まりません。',
  quick: '検証に合格した変更。実装前の提案は挟みません。',
  auto: '受け入れ条件があれば検証に合格した変更、なければ実装前の提案。',
  prepare: '作業環境の検証結果。',
};

function receivingNote({ mode, modes }: Plan): string {
  if (mode !== 'ask') return received[mode];
  // 資料だけのプロジェクトや、開発に使える作業対象がない間は、開発の提案を約束しない。
  const proposal = modes.includes('plan') ? '、開発の提案' : '';
  return `調査結果、企画、下書き${proposal}など、依頼に合うもの。`;
}
