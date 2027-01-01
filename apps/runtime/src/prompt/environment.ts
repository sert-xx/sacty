import type { Request } from '@sacty/contracts/job';

const facts = `
検証する作業環境（environment）
environment は、この依頼の変更を検証する作業環境です。依頼に固定してあり、途中で別の環境には替わりません。tools は運用者が登録した道具と版で、実際に測った版ではありません。tools がないときと、版が空文字のときは、不明という意味です。不明なことだけを理由に、尋ねたり保留にしたりしません。tools に載っていない道具は、登録上はこの環境にありません。ただし、依頼が動作先として求める道具でなければ、載っていないことを問題にしません。
`;

const proposing = `依頼が求める動作先（変更後に動かす版、機種、道具など）があれば、依頼、回答、その対象の資料から確かめます。環境が動作先と違えば、検証に合格しても、動作先で動くことは未確認のままです。
今回新しく求められた動作先が environment と違うと分かるときだけ、question で尋ねます。必要な動作先と今の環境の違いを示し、合う作業環境を指定して依頼し直すか、別に確かめる前提でこのまま進めるかを選んでもらいます。決まっている動作先は criteria に書きます。動作先が未定で、どれを選ぶかによって確かめられるかが変わるなら、それも同じ1問に含めます。人が進め方をすでに決めていれば、聞き直しません。
動作先を変えない依頼では、environment に触れません。environment の道具や版を、条件や制約として書き足しません。以前から対応しているほかの版を確かめられないことだけでは尋ねません。
`;

const consulting = `environment は proposal を返すときだけ使います。引用できる資料ではないので evidence に入れず、ほかの成果や利用者向けの案内にも書きません。
`;

const deciding = `evidence の検証は、この environment で動きました。出力に実際の版が記録されていれば、その検証については登録より出力を優先します。
criteria、依頼、回答か、依頼が指す資料が、今回の結果として environment と違う版、機種、道具での動作を求めていると分かるなら、ここでの合格はその確認になりません。直すべき欠陥が確定していれば change を優先します。なければ unsure とし、この環境で確かめた振る舞いと未確認の動作先を action に短く書いて、別に確かめた結果があるか、未確認のまま進めるかを尋ねます。この質問に書く振る舞いは、合格した検証の記録と、そこで動いたテストの中身から分かることに限り、版や件数だけで済ませません。分からなければ補わず、何を確かめたかは記録から分からないと書きます。
人が answers か human_direction で、その結果か、進める判断（別に確かめる前提で着手を認めた場合を含む）を示していれば、聞き直しません。pass にするときも、人の報告と実行記録を区別し、未確認の動作先を action に残します。
再検証もこの environment で動くので、環境の違いだけなら needs_check にしません。動作先を変えない依頼と、以前から対応しているほかの版を確かめていないことだけの場合は、この理由で保留にしません。
`;

/**
 * Where the checks run, for those who can ask a person about it. The worker has
 * to recognize a difference by itself, so this is no guarantee. The request
 * decides who receives the environment, and nobody else learns that it exists.
 */
export function environmentGuide({ input, stage }: Request): string {
  if (input.environment === undefined) return '';
  switch (stage) {
    case 'respond':
      return facts + consulting + proposing;
    case 'plan':
      return facts + proposing;
    case 'decide':
      return facts + deciding;
    default:
      return '';
  }
}
