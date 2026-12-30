import type { Request } from '@sacty/contracts/job';
import { counterexample, type Stage } from '@sacty/contracts/policy';

import { encode } from './text.js';

/**
 * Whether the reply has a field for required work that could not be done here.
 * The answer of a consultation is delivered even with open points, so only this
 * field can stop it, whatever the material holds. The other stages can ask or
 * withhold their approval, which is enough until skills, which can ask for
 * anything, or a feature that is known to be missing come into play. The choice
 * of an environment names what is missing in its own way, and a proposed
 * operation claims no outcome.
 */
export function reportsUnmet({ context, input, stage }: Request): boolean {
  if (stage === 'respond') return true;
  if (stage === 'choose' || stage === 'verify' || input.lens === counterexample) return false;
  return Object.keys(context.skills).length > 0 || (context.unavailable ?? []).length > 0;
}

const guide = `
必要な作業ができないときの報告（unmet）
依頼を満たすために欠かせない確認や操作が、この環境では実行できない、または結果を得られないときに書きます。最初に分かった場合だけでなく、スキルや資料を使う途中で必要と分かった場合も同じです。使えないと明記されていない機能でも、渡された道具でできなければ実行できません。
求められた最新の値や外部の結果を、手元の表、過去の記録、試験用の値、推測で代用しません。使っていない機能を使った、確かめていないことを確かめた、とは書きません。
手元の資料だけで依頼を満たせるなら [] にします。規約やスキルに外部の機能の記載があるだけの場合、あると便利な確認、依頼の結果を左右しない不明点は報告しません。人が answers で結果を示した作業と、不要と決めた作業も報告しません。テストの実行、検証、レビュー、Git 操作、公開は別の工程が行うので、自分でできなくても対象外です。
feature は使えない機能か足りないもの（120文字以内）、reason は依頼がそれなしで完了しない理由、done は確かめられたこと（なければ空文字）、remaining は人が行うか決める残りの作業です。reason、done、remaining は各240文字以内。同じ機能はまとめて最大5件です。認証情報や接続先は書きません。
人は remaining を読んで答えます。ほかの欄を見なくても分かるように、対象の名前や番号をすべて挙げ、それぞれについて何を確かめるか、何を決めるかを書きます。「両方」「上記」「残りの対象」のような言い方だけで対象を省きません。一つに入りきらないときだけ、同じ機能でも対象ごとに項目を分けます。
`;

/** How the other fields of a stage read beside a report. */
const besides: Partial<Record<Stage, string>> = {
  respond:
    '人が求めた最新の値や外部の確認を得られないなら、unknowns に書くだけで終えず unmet で報告します。依頼に含まれる任意の調査ができないだけなら、報告せず unknowns に書きます。回答は成り立つが残る不明点も unknowns です。同じことを両方に書きません。資料の範囲で答える依頼なら、記載がないと分かったことも回答です。点検、コードの変更、起票はこの相談では行わないので報告しません。報告があるときも、ほかの欄には確かめた範囲の途中結果だけを書きます。\n',
  plan: '報告があるときも、確かめた範囲で提案を書きます。使えない機能の結果を条件や前提にしません。question は、人の選択だけで決まることに使います。\n',
  replan:
    '使えない機能なしで残りの作業を進められるなら報告しません。報告があるときは groups を [] にし、reason に進められない理由を書きます。\n',
  implement:
    '報告があるときは question と dependency を空文字にします。影響を受けない変更は残せます。summary には済んだ変更だけを書き、変更がなければ空文字にします。外部の結果を仮の値で埋めた実装を完成として扱いません。\n',
  observe: '報告があるときも、summary と signals には確かめた事実だけを書きます。\n',
  decide:
    '報告があるときは pass にしません。ほかの担当が触れていなくても、依頼に欠かせない外部の結果が answers と evidence のどちらにもなければ報告します。登録済みの検証を足せば確かめられるなら needs_check です。\n',
  review: '報告があるときは pass にせず、差分に不具合がなければ unsure にします。\n',
};

/** An answer can settle a report, but it can also leave the work as open as before. */
const answered =
  '人が answers で示した結果は人の報告として使い、自分で確かめたとは書きません。結果も、不要という判断も示されていない作業は、まだ欠かせないならもう一度報告します。一部の対象にだけ答えがあるときは、remaining に答えのない対象だけを挙げ、答えのある対象を聞き直しません。\n';

/** A proposal cannot hold open points. */
const answeredConsultation =
  '人の報告を根拠にするときの source は @request です。不要とされた作業は確かめた扱いにせず、proposal を返すとき以外は unknowns に残します。\n';

const missing =
  'この環境で使えない機能の一覧（規約に記載された名前と場所。name がないものは名前を読み取れません）。接続、起動、作成を試みません。\n';

/** How to report such work, and the features that the rules mention but that do not exist here. */
export function unmetGuide(request: Request): string {
  if (!reportsUnmet(request)) return '';
  const { context, input, stage } = request;
  const { unavailable = [] } = context;
  const parts = [guide, besides[stage] ?? ''];
  if (Object.keys(input.answers ?? {}).length > 0) {
    parts.push(answered, stage === 'respond' ? answeredConsultation : '');
  }
  if (unavailable.length > 0) parts.push(`${missing}${encode(unavailable)}\n`);
  return parts.join('');
}
