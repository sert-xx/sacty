import type { Instructions, Request } from '@sacty/contracts/job';

/** Installed in the npm based images. The formatter runs the same binary. */
export const biomeBinary = '/opt/sacty-npm/node_modules/.bin/biome';

/** A person sent existing code back, instead of an automatic repair. */
export function isDirected({ input, stage }: Request): boolean {
  return stage === 'implement' && Boolean(input.human_direction) && Boolean(input.patch);
}

/**
 * This author answers the person directly. A schedule hands over work of its
 * own, so its authors keep the usual opening.
 */
export function isRevising(request: Request): boolean {
  return isDirected(request) && !request.input.work_order;
}

// The answer may be that nothing is wrong, so this does not demand an edit.
const revision = `今の担当は実装です。既存の差分について、human_direction と answers で人が伝えた点に応えます。編集の前に、挙げられた例が今どうなるかを、仕様の文書と利用先のコードも含めて確かめます。
次のどれかに当たる点だけ、必要な最小の変更を実際に作業ディレクトリに書き込みます。求める結果が述べられていて今の結果と違う点、今の結果が依頼・承認済みの条件・既存の契約に反する点、repair の問題のうち今も残り、人の指示と食い違わず、報告だけを根拠にしていない点です。
疑問や報告、原因の推測だけの点は、修正の依頼として届いても変更への合意ではありません。直す点が一つもなければ、ファイルを変更せずに終えます。報告された状態が再現せず、別の入力で似た状態を見つけたときも、依頼や条件に反しなければ変えずに、その入力と結果を summary で知らせます。
変更しない点は、実行とコードからの確認を区別し、確かめた例と今の結果、根拠となる記述やコードの場所を、人が確認できるように summary に書きます。確かめられなければ、代わりに足りない材料を書きます。一つも変更しないときは差分の説明を省きます。
`;

const change =
  '今の担当は実装です。依頼と承認済みの条件を満たす最小の変更を実際に作業ディレクトリに書き込みます。';

const rules = `依頼外の機能、無関係な整形、先回りした抽象化は追加しません。
allowed_paths があればそのパスと配下だけを変更し、max_files や max_lines が指定された場合だけその上限を守ります。修正指示があれば必要な箇所に絞ります。テストを無効にしたり条件を弱めたりしないでください。
関連する既存テスト、同じ役割の実装、共有処理の別の呼び出し元を確認します。以前のテストが失敗するときも、まずその具体例で旧結果を維持すると依頼のどこに反するかを確かめます。反しなければ実装を直して旧結果を守り、明示的な変更や目的に不可欠な変更なら対応するテストも更新します。
受付・処理・保存・表示のうちどの段階を変える依頼かを見極めます。「指定なし」として扱われる入力や、各経路の受け付ける範囲まで暗黙に変えません。明示された例外は優先します。
依頼が種類を表す言葉で結果を求めるときは、同じ意味の代表例と境界の外の例を既存の用語・利用例から見分けます。例示された値専用の処理を足す前に、元の依頼が同じ結果を求める他の入力も確かめます。区別する契約があればそれを保ち、仮定は summary に残します。
既存の利用者が省略できた引数や項目を新たに参照するときは、以前の呼び出し方でも使えるか確かめます。入力の制約や既定値を変更するのは、求められた結果に必要な場合だけです。繰り返し処理では、件数の増加で処理系の上限に当たらないか確認します。
利用者が続けて行う操作は、前の操作の結果を次の入力にして確かめます。保存・復元や取り消しがあれば、データがなくても既存の分岐が次の操作を隠さないか、同じ用途の先例を調べます。異常時にも画面や処理全体の動作を求められたら、その値が通るほかの処理でも失敗しないことを確認し、利用者に近い入口でテストします。依頼外の経路には広げません。
検証とレビューは独立した次の工程で行います。自分で他の工程を開始しません。summary には手直しのときも、差分全体で利用者に何が変わるかを先に書きます。依頼にない仮決めがあればその箇所と内容も含めて合計 240 文字以内にします。採否は判断しません。
`;

export function implementation(request: Request): string {
  return [
    isRevising(request) ? revision : change,
    rules,
    formatting(request),
    escalation(request.input),
    assignment(request.input),
  ].join('');
}

function formatting({ agent, format }: Request): string {
  if (format !== 'biome') return '';
  // Only Codex has a shell to run it with.
  const command =
    agent?.provider === 'codex'
      ? `必要なら変更ファイルだけを対象に ${biomeBinary} check を使ってください。`
      : '';
  return `作業環境が書式を自動調整します。import の並びや lint の指摘は整形では直りません。依頼の変更範囲で対処します。${command}\n`;
}

function escalation({ can_report_dependency: allowed, part }: Instructions): string {
  if (!allowed) return 'dependency と question は空文字です。\n';
  return (
    '既存の挙動を保てば済む場合や、作業量・実装手段の違いでは質問しません。通常 question と dependency は空文字です。担当間の食い違いなど自分で解消できない技術上の依存だけは dependency に240文字以内で書きます。\n' +
    (part
      ? '分担中は question を空文字にし、担当を超える判断は dependency で統括に報告します。\n'
      : '書く前に、利用条件・費用・公開範囲・データの形や扱いについて、依頼・回答・既存の規約から決まらない重要な選択があるか確認します。方向だけが指定され、どの境界にするかで利用者の結果が分かれるなら、最小の増減も合意ではありません。この場合、変更を加えず question に選択肢と影響を含む質問を240文字以内でまとめます。dependency は空文字です。\n')
  );
}

function assignment({ approved_brief: brief, part = 0, work_order: order }: Instructions): string {
  if (order) {
    return `今回の担当は work_order.schedule.groups の第${order.group ?? 0}グループ、第${part}項目（いずれも1始まり）だけです。先に完了した変更は作業場所に反映済みです。元の提案の分担よりこちらの順番を優先し、目的・範囲・条件は守ります。\n`;
  }
  if (part > 0) {
    return `分担中です。今回実装するのは approved_brief.approach の ${part} 番目（1始まり）だけです。他の項目は別の担当が同じ基準版から作業します。全体の条件を守り、別の担当の作業に手を広げないでください。\n`;
  }
  if (brief?.parallel) {
    return '今回は統合後の担当です。依頼全体を見て、残る問題だけを解決してください。再分割しません。\n';
  }
  return '';
}
