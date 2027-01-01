// 依頼を始めると、何を読み、どこへ書き込み、何が届くか。受付の規則はサーバーが決め、ここでは送る前に説明する。
import { counted } from '@/features/contexts/model';
import { locale, read, say, text, type Text } from '@/lib/locale';
import type { Catalog, CatalogProject, TaskMode } from '@/lib/types';
import { callsAgent, changesCode, type Draft, type Plan } from './draft';
import { shortPaths } from './registered';

/** どれも、作った時の言語の文。覚えておかず、描画のたびに作る。 */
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
      ? say(
          '自動では書き込みません。コードを変更した場合は、検証に合格した差分を Sacty で確認して承認します。',
          'Nothing is written automatically. If the code changes, you review the changes that passed verification in Sacty and approve them.',
        )
      : say('ありません。コードも GitHub も変更しません。', 'Nothing. Neither the code nor GitHub is changed.'),
    receiving: receivingNote(plan),
  };
}

function range(paths: string[]): string {
  const place = paths.length ? shortPaths(paths) : say('リポジトリ全体', 'entire repository');
  return say(`（${place}）`, ` (${place})`);
}

/** 読み取るコード。読まないときは空文字列。PR の作成先があっても、サービス側の Git を読むなら、そう示す。 */
function codeOf(catalog: Catalog, { notes, project, registered }: Plan): string {
  if (notes) return '';
  if (registered) {
    const { local, sources, target } = registered;
    if (!target)
      return say('作業対象のソース（対象はまだ未定）', 'the source code of the repository (not decided yet)');
    return say(
      `${local ? 'サービス側のローカル Git にある' : ''}作業対象 ${target} のソース${range(sources)}`,
      `the source code of repository ${target}${local ? ' in local Git on the server' : ''}${range(sources)}`,
    );
  }
  const p: CatalogProject | undefined = catalog.projects[project];
  const paths = range(p?.source_paths ?? []);
  return p?.source === 'github'
    ? say(`GitHub の ${p.github} のソース${paths}`, `the source code of ${p.github} on GitHub${paths}`)
    : say(`サービス側のローカル Git のソース${paths}`, `the source code in local Git on the server${paths}`);
}

function readingNote(catalog: Catalog, { refs }: Draft, plan: Plan): string {
  const code = codeOf(catalog, plan);
  if (plan.preparing)
    return say(
      `変更前の${code}だけを使います。依頼文と過去の成果は使いません。`,
      `Uses only ${code}, as it is before any changes. Your request and earlier results are not used.`,
    );
  const cited = catalog.orchestrator ? refs.length : 0;
  if (locale() === 'en') {
    const items = [plan.issue ? 'the content of the Issue' : 'your request', 'rules', 'documents'];
    if (cited) items.push(counted(cited, 'referenced result'));
    if (code) items.push(code);
    const listed = new Intl.ListFormat('en').format(items);
    return code ? `Uses ${listed}.` : `Uses only ${listed}. No code is fetched.`;
  }
  const texts = [plan.issue ? 'Issue の内容' : '依頼文', '規約・資料'];
  if (cited) texts.push(`参照する成果 ${cited} 件`);
  const listed = texts.join('、');
  return code ? `${listed}と、${code}を使います。` : `${listed}だけを使います。コードは取得しません。`;
}

function unsentNote(catalog: Catalog, plan: Plan): string {
  if (!callsAgent(plan)) return say('AI は呼び出しません。', 'No AI is called.');
  const recipients = plan.registered ? plan.registered.recipients : catalog.recipients;
  return recipients
    ? say(
        '接続済みの AI がないか、すべてデモ応答です。',
        'Either no AI is connected, or all responses are demo responses.',
      )
    : say(
        '送信先の AI を確認できません。運用者に確認してください。',
        'The AI that receives this task cannot be confirmed. Check with your operator.',
      );
}

const received: Record<Exclude<TaskMode, 'ask'>, Text> = {
  research: text(
    '調査結果。根拠と未確認の点も分かります。',
    'Research findings, including the evidence and what is still unverified.',
  ),
  epic: text('エピックの下書き。', 'An epic draft.'),
  'research-epic': text('調査結果と、エピックの下書き。', 'Research findings and an epic draft.'),
  page: text('利用者向けページの下書き。', 'A draft of a user-facing page.'),
  inspect: text('点検の結果。', 'The results of the checks.'),
  plan: text(
    '実装前の提案。承認するまで実装は始まりません。',
    'A plan before implementation. Implementation does not start until you approve it.',
  ),
  quick: text(
    '検証に合格した変更。実装前の提案は挟みません。',
    'Changes that passed verification. No plan comes first.',
  ),
  auto: text(
    '受け入れ条件があれば検証に合格した変更、なければ実装前の提案。',
    'Changes that passed verification if there are acceptance criteria. Otherwise, a plan before implementation.',
  ),
  prepare: text('作業環境の検証結果。', 'The verification result of the environment.'),
};

function receivingNote({ mode, modes }: Plan): string {
  if (mode !== 'ask') return read(received[mode]);
  // 資料だけのプロジェクトや、開発に使える作業対象がない間は、開発の提案を約束しない。
  const developing = modes.includes('plan');
  return say(
    `調査結果、企画、下書き${developing ? '、開発の提案' : ''}など、依頼に合うもの。`,
    `Whatever suits the request, such as research findings, an epic, ${developing ? 'a draft, or a development plan' : 'or a draft'}.`,
  );
}
