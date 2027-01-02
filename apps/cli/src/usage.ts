import release from '../../../package.json' with { type: 'json' };

/** Bundled at build time so a standalone CLI never reads a caller's package.json. */
export const productVersion = release.version;

export const upUsage = `sacty up [--port PORT]

  ローカルの画面、API、タスク処理を起動します。既定は 127.0.0.1:4700 です。
  先にプロジェクトを登録してください。設定前に試すには sh demo.sh を使います。
  表示された URL は共有しないでください。Ctrl+C で停止します。
  SACTY_V2_ACCESS_REF がある場合、固定トークンは URL に含まれません。
  設定を指定する場合は sacty -config FILE -state DIR up の順に書きます。
  画面と API は同じポートを使います。共有環境では serve を使ってください。
`;

export const usage = `Sacty  調査・企画・開発を依頼し、成果を受け取る

  sacty up [--port PORT]    ローカルで起動（既定は 127.0.0.1:4700）。Ctrl+C で停止
  sacty-v2 [-config sacty-v2.yaml] [-state DIR] [-driver sqlite|postgres|mysql] [-dsn-ref env:NAME] [-json] <command>
  sacty-v2 -server URL -access-ref env:NAME [-admin-ref env:NAME] <command>

  プロジェクトは ~/.sacty/config.yaml の projects に、名前と Git の URL で登録します。
  SACTY_CONFIG（ファイル）か SACTY_PROJECTS_JSON（{"名前": "URL"}）があれば、そちらだけを読みます。
  -config は認証と実行先などの運用設定です。省略時は sacty-v2.yaml を読み、なければ手元の Docker を使います。
  -config のファイルに projects があり、2 つの変数がなければ、~/.sacty/config.yaml は読みません。
  -state の既定は SACTY_V2_STATE、なければホームディレクトリの .sacty-v2 です。
  -driver と -dsn-ref は設定ファイルの database の代わりに使います。
  -admin-ref は遠隔から外部の自動受付を管理するとき、Git への提案と project-edit に指定します。
  -json は機械向けの JSON で表示します。共通の引数はコマンド名の前に置きます。

準備と運用
  check                     設定、登録、規約を検査し、AI の送信先とドラフト PR の自動作成先を表示（秘密は取得しない）
  check -outstanding        up、serve、work を止めた後に、片付いていない依頼と結果の分からない公開を全件から探す
                            （依頼は変えず、履歴がなければ作らない。AI、GitHub、公開先、実行先には接続しない。
                              正常に終わっても、PR やコンテナが残っていないことの確認にはならない）
  projects                  選べるプロジェクトと、使えない登録の理由、AI の送信先
  projects NAME [-context]  今の定義、作業対象、ドラフト PR の自動作成先、規約と確認値を Git から読む（-context は規約の内訳）
  project-edit NAME         登録した Git の今の設定、変更の履歴、提案済みの PR（変更は次の順）
    project-edit NAME -draft [-restore コミット] > 控え.yaml    編集するか、前の版に戻す控えを書き出す
    project-edit NAME -check < 控え.yaml                 差分、影響、確認値を表示（Git には書かない）
    project-edit NAME -preview 確認値 < 控え.yaml        確認した内容をドラフト PR に。再実行すると照合
  migrate-v1 [--apply]      v1 のプロジェクト登録を確認。--apply で設定をバックアップして更新
  convert-v1 [-name NAME -url URL] < エクスポート.json v1.31.0 でエクスポートしたプロジェクトから設定案を表示（保存、登録、接続はしない）
  survey PROJECT [-target NAME] [-backend NAME]  言語、依存、CI、その実行先で利用できる作業環境を調査（作業対象が 1 件なら -target は省略可）
  prepare -project NAME [-target NAME] [-preview 確認値] [-environment NAME] [-backend NAME]  未変更の版で環境を検証
  context [NAME]            運用設定の contexts にある規約とスキルの合成結果と Git の版（登録したプロジェクトは projects NAME -context）
  context-edit -name NAME -layer ID -commit SHA -file PATH [-preview HASH]   標準入力で変更を確認・保存
  serve [-listen HOST:PORT] ブラウザーと API、タスクの進行を起動
    [-public-origin https://HOST -token-ref env:NAME]  共有 DB と HTTPS 入口を使う場合だけ指定
  work [-drain]             画面なしで処理（-drain で判断待ちまで）。PR 方式の依頼は、ドラフト PR の作成まで進める
  bridge -backend NAME -token-ref env:NAME  コンテナ実行 API を起動
  manager -backend NAME [-as manager] [-publish] [-health-port N]  同居する Agent Manager を起動
  catalog                   遠隔サービスで選べる対象と AI の送信先を表示（-server を指定した場合だけ）
                            （pr_first が true の対象は、検証後に github のリポジトリへドラフト PR を自動で作る）
  version                   版を表示

依頼
  create -project NAME -title TITLE [-criterion TEXT ...] [-body TEXT]
  create -project NAME -issue N|URL
    [-target NAME] [-preview 確認値]
    [-mode ask|research|epic|research-epic|page|inspect|plan|quick|auto] [-from ID@版 ...] [-context NAME] [-backend NAME] [-environment NAME]
    [-lenses acceptance,scope,maintenance] [-path PATH ...] [-key KEY]
    -body - で本文を標準入力から読みます。-key は重複送信を防ぐ識別子です。
    Git 登録の相談（ask）に届いた提案は、develop で作業条件を決めてから同じ ID で承認できます。最初から開発なら -mode plan も選べます。
    -target は、プロジェクトの repositories.yaml に書かれた作業対象の名前です。
    -preview を付けると、確認した後にプロジェクトの内容か AI の送信先が変わっていた場合は受け付けません。
    ただし、接続方式が同じまま base_url、region、認証の参照などを変えても検出せず、受け付けて新しい接続先へ送ります。
    受付済みの依頼は、使った接続先の設定が変わると保留になります。
    作業対象の名前、確認値、AI の送信先は projects NAME で表示します。
    総合判断では常に3観点を確認します。-lenses は統括を使わない設定（defaults.orchestration: false）でだけ有効です。

確認
  list                      更新の新しい 200 件までのタスクと作成者
  show ID                   結果と次の操作
  show ID -costs            試行ごとの担当、使用量、標準 API の単価で換算した額と根拠
  show ID -context          受付時の Git の版とプロジェクトの決定（-json で規約全体）
  show ID -context -compare  現在の設定と Git で決定の追加、変更、適用外を調べる
  artifact ID@版           指定した成果と元の依頼・根拠
  sharing ID@版 -rev N -mode stop|resume    指定した版の引き継ぎを停止・再開
  redirect ID -rev N [-mode 種類] [-note 補足]    相談の種類や前提を訂正（種類の既定は ask）
  github-check -project NAME [-target NAME]    GitHub の接続診断（書き込みなし）
  inbox | poll             受付・定期予定の一覧、または一度巡回
  intake-preview < subscription.json
  subscribe < registration.json
  intake-action ID -rev N -action pause|resume|run|scan
  jira -project NAME -site NAME -ticket KEY_OR_URL [-target NAME] [-backend NAME] [-report] [-receipt ID] [-retry ID]
  jira-report ID -rev N [-missing]  結果通知の照合または拒否後の再試行。未反映を人が確認した場合のみ -missing
  issue-retry ID -rev N     取消済みの Issue を改めて受け付ける
  bundle [-key KEY] < request.json    複数対象の調査と提案を依頼
  audit ID [-delivery N]               納品版ごとの監査と、根拠、費用、判断を表示
  audit-report ID -delivery N -rev N -note 再現条件 [-task 子ID] [-ref 原典]
  audit-assess ID -delivery N -rev N -choice keep|dismiss -reason 理由
  audit-retry ID -delivery N -rev N    失敗した分析や報告追加後の再分析（追加費用あり）
  audit-rescan ID -delivery N -rev N   原典の復旧後に点検し直す
  audit-cleanup ID -delivery N -rev N  残った分析環境を回収
  operations                            登録済みの外部操作と版を表示
  operate [-key KEY] < request.json     読み取り、変更案または単発の更新を依頼
  operation-decision ID < decision.json 変更値の指定、再照合、再試行または取消
  reassign ID -rev N -stage STAGE -provider NAME [-restart]  選んだ工程の担当を交代
  bundle-approve ID < approval.json  全対象の方針と適用順を承認
  combination-retry ID -rev N -name NAME  失敗した組み合わせだけを再確認
  review-pr -project NAME -url PR_URL [-target NAME] [-backend NAME]
  review-refresh ID -rev N         現在の版・議論と照合して再レビュー
  review-post ID -rev N -select ID,ID|none [-omit 見送り理由]
  review-reconcile ID -rev N       投稿を再送せずに照合
  review-repair ID -rev N -select ID,ID     選んだ指摘を別依頼で修正
  repair-append ID -rev N -digest SHA256    差分を確認して同じ PR に追記、応答不明なら照合だけ
  page-preview ID -target 名前    公開先、外部に送る本文と照合用の値を表示
  page-publish ID -rev N -target 名前 -preview 照合値    確認した本文を反映
  page-reconcile ID -rev N [-page-id ID]    再送せず反映結果を照合
  page-release ID -rev N -edition 資料版 -stopped -absent    処理の停止と未反映を確認した保留を解除（再送しない）
  decisions ID              観測の根拠、指摘の採否、過去の判断と人の回答
  logs ID                   現在の差分の検証コマンドと記録した出力（変更前の検証は -json show ID）
  recall ID [-q 検索語] [-offset N]    依頼の原文・訂正・判断・検証を検索
  recall ID -ref 原典番号 [-diff]     当時の記録や修正前の差分を確認
  feedback ID -rev N -ref 原典番号 -mode watch|withdraw|reject|clear -reason 理由
  develop ID -rev N [-target NAME] [-environment NAME] [-backend NAME] [-preview 確認値]
    相談の作業条件を確認します。対象の候補は projects NAME で表示。-preview で条件を確定します。実装には別途 approve が必要です。
  learn ID -rev N -ref 原典番号 [-note 補足] [-key 再送キー]    選んだ記録から知識案を依頼
  knowledge 知識案ID -rev N -layer 層 -name 名前 [-preview 確認値]   Git への提案
  knowledge ID -rev N -ref 原典 -when 場面 -rule 決定 -layer 層 -name 名前 [-preview 確認値]
  history ID                進行履歴
  diff ID                   未承認も含む現在の差分
  patch ID                  検証済みのパッチを標準出力へ

操作
  approve ID [-note 回答]    提案を承認（直接編集時は -rev N -brief - で標準入力の JSON を使用）
  revise ID -note 指示 [-path FILE ...]  修正を依頼（現在の差分から修正先を限定可能）
  replan ID -rev N -note 理由      目的を保ち、残作業の順序と分担を見直す
  amend ID -rev N -criterion 条件 [-replace 番号] [-implement-if-needed|-implement-now]  条件を変更し再判定
  recheck ID -rev N               管理者が設定に追加した検証も含め、同じ差分を再検証
  answer ID -note 回答       判断を保留した質問に回答
  pause | resume | retry | cleanup | cancel ID
  accept ID                 検証済みの差分を承認（PR 方式の依頼は GitHub の PR で承認）
  publish ID [-docker-gh IMAGE]    承認済みの差分からドラフト PR を作成
  reconcile ID [-docker-gh IMAGE]  中断した公開を照合（PR 方式の依頼では PR のマージも確認）
    PR 方式は、GitHub のリポジトリを対象にした新しい開発の依頼です。検証と内部の判断を通過すると、差分の承認を待たずにドラフト PR を作ります。
    GitHub の宛先がない開発は、差分を承認してパッチで受け取ります。調査、点検、環境の準備、デモでは PR を作りません。
    方式は受付時に決まり、受付済みの依頼では変わりません。依頼ごとの方式は show ID で確認できます。
    PR を直すときは、マージや下書きの解除の前に revise を使います。同じ PR を更新し、終わるまで前の版をマージしません。
    -docker-gh は、この端末の gh の認証を渡してよいローカル Docker のイメージです。Git 操作だけをそのコンテナで行います。

各操作で -rev N を指定すると、その版のときだけ処理します。
コマンド名の後に -help を付けると、実行せずに使い方を表示します。
`;
