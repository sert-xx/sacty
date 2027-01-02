# Agent Manager API v2

統括と同居する実行管理サービスです。HTTP で通信できれば、実装の言語は問いません。Manager が受け持つのは、コンテナの起動、照会、標準入出力の中継、破棄と、必要なら Git 操作です。成果の採否は統括が決めます。

| 知りたいこと | 正本 |
|---|---|
| 通信の形式 | [OpenAPI 3.1](../api/manager-v2.yaml) |
| 型と上限 | [Manager](../packages/contracts/src/backend.ts) · [Runtime](../packages/contracts/src/job.ts) |
| 標準版の動作 | [HTTP](../apps/manager/src/server.ts) · [許可と排他](../apps/manager/src/service.ts) · [Docker](../packages/execution/src/docker.ts) · [Kubernetes](../packages/execution/src/kubernetes.ts) |
| 最小の独立実装 | [Node.js だけで動く例](../examples/manager/local.mjs) |

`stage` は Runtime が解釈します。`respond`（調査・企画・開発提案）を含め、Manager で工程別のルーティングをする必要はありません。[工程別の入出力](runtime.md)も参照してください。

`request.discovery` は [関連候補の検索](configuration.md#手本になる実装を探す)を選んだ場合だけ届きます。検索の実行には既にロードした対象を使います。Manager に検索用のエンドポイントや索引の転送を追加する必要はありません。

## 版をそろえて更新する

| 版 | 意味 |
|---|---|
| `X-Kouba-Protocol: 2` | Manager API の版 |
| `request.version: 1` | Runtime に渡す要求の版 |
| `sacty-v2 version` | 製品の版。`sacty-v2`、`sacty-control`、`sacty-manager`、ワーカーのイメージでそろえる |
| [OpenAPI](../api/manager-v2.yaml) の `info.version` | 仕様書の版。任意の項目を足したときも上がる。通信では送らない |

前の二つが同じでも、製品の版が違うと、新しい工程や項目を拒否することがあります。標準 Manager は要求と結果の内容も検証するため、中継だけでも更新が必要です。`X-Kouba-*`、Host の `kouba.local`、`/usr/local/bin/kouba-worker` は公開済みの契約の識別子です。製品名に合わせて書き換えないでください。

任意の[操作比較](comparison.md)を使う時は、先に Runtime と制御側を対応版に更新します。追加する API はありません。`observe` の `input.lens=counterexample` で入力を提案し、`verify` の `input.mode=measure` で指定の操作を実行します。実測には `request.credential` がなく、`request.probe_input` と1件の `checks` が届きます。原版では `workspace.delta` がなく、候補では対象の差分を重ねます。結果の `sample` は通常の `checks` とは別です。Manager は操作の採否を判断せず、要求、結果をそのまま中継します。

依頼には実行イメージが固定されます。設定のイメージを変えると、進行中の依頼は切り替わらず[保留になります](settings.md#変更の効き方)。

1. 新規受付を止め、実行中に加えて保留・一時停止・承認待ちも確認します。旧環境で再開する案件は旧版で完了させます。公開処理の途中なら、実際の PR 作成状況を確認します。PR 方式で作った下書きの PR は、更新後に起動すると[自動レビュー](guide.md#pr-を作った後の自動レビュー)の対象になります。
2. 旧版の CLI・サービス、設定とワーカーのイメージをダイジェストで保管します。旧サービスを停止して DB をバックアップし、制御側、Manager、Runtime・ワーカー、遠隔 CLI の版をそろえます。Manager を先に、`serve` か `work` を後に起動してから、新規受付を再開します。
3. **「実行先の応答が契約に一致しません」で止まったら**、送信済みの処理と残っているリソースを先に照合します。必要なら旧版一式と更新直前のバックアップを隔離した環境に復元して調べます。新旧のサービスを同じ DB に同時接続しません。新環境でやり直す場合は、基準コミットと元の要求・訂正を確認したうえで新しい依頼として全検証を行います。過去の DB のイメージ参照や判断記録は書き換えません。

### 仕様書 2.7.0 の変更

`respond` で使う `request.input.services`、前回試行の `request.input.previous_service_calls` と、Runtime が返す `result.service_calls` を追加しました。[サービス別の許可](linked-services.md)を使わない場合はこれらを省略します。独自の Manager は、[実行側での経路の準備と照合](runtime.md#外部サービスの呼び出し)を行います。対応していない実行先は、権限を落として実行せず要求を拒否します。制御側から認証値、Proxy のアドレス、API の応答本文を渡す必要はありません。

外部サービスを伴う `POST /v2/submit` で、登録の不一致や認証参照の解決失敗でワーカーに依頼を送っていないことが確実な場合に限り、`422` と `{"error":"not_dispatched"}` を返します。送信後の応答消失や不明な状態には使いません。制御側が最初の送信を断られた場合は設定を直して再試行できます。受理された更新権限を後続の試行に引き継ぐことはありません。

通信は `X-Kouba-Protocol: 2` のままです。未対応の項目は `400 invalid` とし、確認できない作業は「未完了」にします。既存の `previous.append`、`request.input.pull_review`、`request.input.inspect_pull`、`result.analysis` の `evidence_id` と、`POST /v2/operate` の `422 not_dispatched` の扱いは変わりません。

### 仕様書 2.6.0 の変更

他者 PR の再レビュー（`request.input.inspect_pull`）で、`result.analysis` の `decisions[]` に任意の `evidence_id` を追加しました。引用が変わった旧指摘の `open` 判定から、同じファイルで残る問題を示す今回の候補を1件だけ参照します。統合時の `inspect_pull.context` の候補には、今回の観測で追加行を照合できたかを示す `observed` と、元の行の引用が今も一致するかを示す `current_line` があります。旧指摘の `current_line` が偽で、今回観測した未投稿・未見送りの `waiting` 候補を `duplicate` と判定したときだけ根拠を引き継ぎます。参照しない場合は省略または空文字を使えます。旧形式の結果も受理し、根拠が不足した旧指摘は保留します。未知の項目を拒否する旧版の統括と混在させず、制御側と Manager、Runtime の版をそろえてください。

通信は `X-Kouba-Protocol: 2` のままです。`previous.append`、`request.input.pull_review`、`POST /v2/operate` の `422 not_dispatched` の条件は従来どおりです。未対応の項目は `400 invalid` で拒否し、確認できていない作業を「未完了」として扱います。

### 仕様書 2.5.0 の変更

登録した外部作業だけが任意の `POST /v2/operate` を使います。Manager も同名の `operations` を読み、`-as` と一致する登録について、対象、経路、引数を照合します。公開用の `-publish` とは独立しています。過去の要求を送り直さず、`reconcile` では読み取りだけを行ってください。起動前の拒否を `422 not_dispatched` と明言できる場合に限り、再試行を案内します。通信断から未送信を推定しません。[外部作業の準備と照合](operations.md)も参照してください。

`X-Kouba-Protocol: 2` を維持します。`request.input.inspect_pull`、`result.analysis`、`previous.append`、`request.input.pull_review` に変更はありません。未対応の操作や項目は `400 invalid` で拒否し、未確認の結果を「未完了」として扱います。統括の切り替え前に Manager と Runtime を更新してください。

### 仕様書 2.4.0 の変更

他者 PR の差分レビューに `request.input.inspect_pull` と `result.analysis`、確認済み差分の追記に `previous.append` を追加しました。GitHub の識別子は明示したホストを含められます。既存の `request.input.pull_review` は自作 PR の見直し専用です。

`X-Kouba-Protocol: 2` は変わりません。独自実装はホスト、先端、対象ブランチ、観測結果を欠落なく渡してください。未対応時は `400 invalid` を返します。観測できなかったレビューは「未完了」とし、新しい PR や別の書き込みに変換しません。統括より先に Manager と Runtime の対応を確認してください。

### 仕様書 2.3.0 の変更

`submit` の要求に、任意の `request.input.pull_review` を加えました。公開した版の[自動レビュー](guide.md#pr-を作った後の自動レビュー)で、GitHub の CI の状態とコメントを担当に渡す項目です。`X-Kouba-Protocol: 2` と `request.version: 1` は変わらないので、通信の版では対応の有無を見分けられません。

2.2.0 に合わせた独自の Manager を使っている場合は、統括を更新する前に次を確かめます。

- **要求をそのまま中継する実装**　変更は要りません。Runtime を含むワーカーのイメージを、統括と同じ版にそろえます。
- **要求の項目を検証する実装**　`pull_review` を仕様書の形で受け付けるようにします。この項目がない要求も、これまでどおり受け付けます。
- **ログと保存**　要求の内容を残していないことを確かめます。理由は[中継の注意](#runtime-への中継)にあります。
- **試験**　[適合試験](#適合試験)は AI の工程を含まず、この項目を確かめません。`pull_review` を付けた `observe` の要求が、変わらずに Runtime へ届くことを別に確かめます。

対応していない Manager か Runtime が `400 invalid` を返すと、PR のレビューは「未完了」で終わります。合格にはならず、発行した PR と版も変わりません。**後から対応版にそろえても、それだけでは同じ版のレビューをやり直しません。** CI が変わっただけでも同じです。対象に書き込める人がその版に新しく投稿するか、投稿を編集するまで再開しないので、PR を直接確かめてください。以前のイメージに固定された依頼は、更新した後もこの状態になることがあります。

## まずデモで交換する

必要なのは Node.js 26.15.1 以上と npm、Git、手元の Docker です。ローカルの `socket` は設定ファイルから解決した絶対パスで 103 バイト以内です。深い場所に展開した場合は、同じユーザーだけが使える短い専用ディレクトリを選び、統括と Manager の両方に同じパスを指定してください。

端末 A で次を実行します。

```sh
make demo-setup
bin/sacty-manager -config examples/sacty-v2.manager.yaml -backend local
```

端末 B で画面を起動し、表示された URL を開いてデモを依頼します。

```sh
DEMO_API_KEY=synthetic-local-demo-value bin/sacty-v2 -config examples/sacty-v2.manager.yaml -state .local/manager-demo serve
```

端末 A を Ctrl+C で停止し、代わりに次のコマンドを起動すると、同じ画面から別実装を利用できます。ローカル入力専用で、既定でワーカーのネットワークは無効です。外部 AI に接続する場合に限り、信頼済みのイメージを選び最後に `--online` を指定します。GitHub 取得や PR 公開は標準版を使ってください。

```sh
node examples/manager/local.mjs .local/agent-manager/api.sock sacty-v2-demo:dev
```

[設定例](../examples/sacty-v2.manager.yaml) の `manager` が統括から見える実行先です。`-as NAME` で別の接続名を選べます。`-backend NAME` は Manager が管理する Docker または Kubernetes の設定を選びます。両方に `workspace: task` と同じ `image` を指定します。制御側には Docker ソケットや kubeconfig を渡す必要がありません。実際のプロジェクトでは `backends: [manager]` と明記し、他の実行先を選択できないようにします。デモの `providers` には模擬用に両方の接続先があるので、[送ってよい接続先だけ](configuration.md#送る相手を決める)に書き換えます。

## 標準版に必要な環境

| 対象 | Manager を動かす環境に用意するもの |
|---|---|
| Docker | `docker` CLI と、取得済みのイメージ。自動では取得しません。統括との接続は `socket` だけです。GitHub を使う場合、接続先は同じ端末の `unix://` に限ります |
| Kubernetes | `kubectl` と、設定に明記した `kube_context`、専用の `namespace`。[権限と通信制限](runtime.md#kubernetes-の準備)を先に適用します。`-health-port 4783` を付けると、操作できない別ポートで `GET /readyz` にだけ 204 を返します |
| GitHub | github.com にログイン済みの `gh`、または `GH_TOKEN`。取得には対象リポジトリの読み取り、公開には Contents と Pull requests の書き込みが必要です。ワーカーには github.com への通信と、`git` と `gh` の入ったイメージが必要です |

標準のワーカーイメージ（`make image`）には `git` と `gh` が入っています。デモ用のイメージには入っていません。[GitHub Enterprise Server の接続](pr-review.md#github-enterprise-server)は模擬検証段階です。Manager は `host/owner/repo` を別のリポジトリとして扱い、ホスト名を落としてはいけません。`previous.append` は既存 PR への追記専用です。対応しない場合は `400 invalid` とし、新規 PR 作成や通常の更新として処理しません。

### 使える GitHub のリポジトリ

標準版が使えるリポジトリは、起動時に `-config` で渡した運用設定で決まります。[URL の登録](settings.md#git-の-url-で登録する)は、`-publish` を付け、環境変数で渡したときだけ、公開先の確認に使います。`~/.sacty/config.yaml` を自動では読みません。

| 操作 | Manager に必要なもの |
|---|---|
| `projects` に書いたプロジェクトの取得 | この Manager を使う `source: github` のプロジェクトに、同じ `github`。取得できる範囲は下の表のとおり |
| URL で登録したプロジェクトの作業対象の取得 | `git_access.repositories` に作業対象の URL。`projects` に同じリポジトリがあれば、その `source_paths` にも従う |
| `projects` に書いた公開先への公開 | `-publish` と、この Manager を使う `source: github` のプロジェクトに、同じ `github` と `branch` |
| URL で登録したプロジェクトの作業対象への公開 | `-publish`、統括と同じ登録、`git_access.repositories`。[条件と優先順位](git-project.md#manager-から-pr-を作る)を満たすものだけ。**`git_access.repositories` だけでは公開できない** |

取得する範囲（`source.paths`）は、作業対象の `source_paths` で決まり、省くと全体です。Manager は、運用設定が許す範囲と照合し、合わなければ取得を始めずに `403 access` を返します。

| 同じリポジトリの、この Manager を使う `source: github` のプロジェクト | 取得できる範囲 |
|---|---|
| `source_paths` を書いたものだけがある | 書いた内容と順序まで同じ指定だけ。その一部や全体は、`git_access.repositories` にあっても断る |
| `source_paths` のないものがある | 全体と、その中の一部 |
| ない | `git_access.repositories` にあれば、全体と、その中の一部。なければ取得できない |

**公開のために `source_paths` のないプロジェクトを `projects` に足すと、そのリポジトリ全体の取得も許します。** 範囲を絞った別のプロジェクトがあっても変わりません。取得も絞るなら、同じリポジトリのプロジェクトすべてに `source_paths` を書き、作業対象の指定と順序までそろえます。範囲の違う作業対象があれば、プロジェクトを分けます。

## 接続条件

複数の[作業環境](environments.md)を使う場合、標準 Manager は許可された構築済みイメージと `spec.image` を照合します。許可する範囲は、起動時に設定ファイルから読みます。変えたら Manager も再起動してください。独自実装も未登録のイメージを拒み、`choose` などの工程や `format` は Runtime に転送します。

切り替え時には、新しい環境名で登録し、既存の依頼が完了するまで以前の設定とイメージを残してください。許可撤回は `403 access`（公開だけは `422 unwritten`）、一時的な読込障害は `503 unavailable` です。撤回後や設定障害時も `remove` は受け付けます。起動を断った環境の `remove` も、対象がなければ成功です。断ると、依頼は後片付けの保留から進めず、再試行も取り消しもできません。削除前に実体とイメージ、起動条件、所有者を照合します。撤回後の `inspect` は終了を確認するための `lost` または `missing` だけを返せます。実体 ID や作業結果は返しません。

- 同じ運用者が管理する専用ディレクトリ（0700）内の `socket` を使用します。所有者は統括と Manager の実行ユーザーと同じにし、ほかにはマウントしません。パスは設定ファイルからの相対指定または絶対指定で、展開後 103 バイト以内、末尾は `.sock` です。
- Kubernetes を扱う同居サイドカーに限り、`socket` の代わりに `base_url: http://127.0.0.1:4782` のような明示したループバック IP とポートを選べます。外部公開、ポート転送、別テナントとの共有、ログプロキシは禁止です。API に認証機能はありません。HTTP ヘッダーの検査はブラウザからの誤操作を防ぐもので、同一ホストのプロセスを識別できません。
- HTTP/1.1 の POST のみです。Unix ソケットの Host は `kouba.local`、TCP は IP とポート。`X-Kouba-Protocol: 2` と `Content-Type: application/json` を指定し、Origin、ブラウザ由来のヘッダー、クエリを付けません。リダイレクトとプロキシを無効にしてください。要求の上限は 64 MiB ＋ 4 KiB、Runtime への入力は 64 MiB、応答は 12 MiB。JSON の重複キーは使えません。
- 応答の Content-Type は、エラーも含めて `application/json` だけにします。`; charset=utf-8` が付くと統括は拒否します。`ensure` と `remove` の成功は `{}` です。未知の項目を足した応答も拒否します。
- 統括が応答を待つのは、`ensure`・`inspect`・`load`・`submit` が 75 秒、`remove` が 25 秒、`publish` が 150 秒です。時間切れと `503 unavailable` は、3 回まで間隔を空けて照合し直します。ほかのエラーと `publish` は自動で再送せず、人の判断を待ちます。
- 統括からの `request` は CLI 用の資格情報を含み得ます。標準入力だけで中継して保存・記録しません。資格情報を URL・コマンドライン・Pod 定義に載せないでください。未知の拒否や未確認の結果は成功として扱いません。

## 実装の手順

1. `/v2/ensure` で `spec.runtime` に対して環境を一つ確保します。`image` は運用者設定と一致するときだけ使用し、未登録なら `403 access` です。`spec.instance` で指定された実体が既になければ、作り直さず `404 missing` を返します。`/usr/local/bin/sacty-runtime runtime RUNTIME local LIFETIME` を起動し、自動再起動は無効にします。標準イメージの `/usr/local/bin/kouba-worker` は同じプログラムの別名です。LIFETIME は `min(86400, ttl_seconds × 10)` 秒です。同じ環境の後続試行では `spec.id` と `stage` が変わります。作業用の書き込み先は /tmp のみです。
2. `/v2/inspect` では対象が本当に存在しなければ `missing`、準備中は `starting`、停止済みなら `lost`。通信障害は HTTP 503 です。稼働中は下記の方法で Runtime へ照会し、戻りの `status` に不変の `instance` を足します。最初の `ready` から統括はその実体 ID を固定します。指定された実体と異なる場合は投入も削除もせず HTTP 409 です。
3. `/v2/load` ではローカルの `source.files` または接続を許可された GitHub の指定コミットを一度だけ準備します。同じ入力なら同じ `manifest`、異なる入力なら 409 を返します。統括は `manifest` 全体から基準版の指紋を計算するため、中継時に項目を変えません。実行前に GitHub 認証を撤去します。取得が不要な後続試行には基準版の指紋と差分だけが届きます。
4. `/v2/submit` は同じ試行 ID と同じ意味の入力に対して同じ状態または結果を返します。残り時間と資格値の更新、任意の `usage_details` の有無の違いだけを許します。`running` または `finished` を返し、結果は環境を破棄するまで照会可能にします。複数 ID が同時に実行できます。`finished` には必ず `result` を付けます。
5. `/v2/remove` は環境単位です。実体 ID を照合し、確保中ならその処理の完了を待って停止・破棄します。既に消えていれば成功。統括は `inspect` の `missing` まで確認します。期限後に結果を発見しても採用しません。切断自体はキャンセルの意思表示ではありません。
6. `/v2/publish` は任意です。標準版で許可するには起動時に `-publish` を追加します。[許可した公開先](#使える-github-のリポジトリ)と基準ブランチだけに限定します。標準版は、`-publish` がない場合、公開先や基準ブランチが一致しない場合、登録した Git で公開先を確かめられない場合に、何も書き込まず `422 unwritten` を返します。独自実装も、公開を始めていないと確実に言えるときだけ同じ符号を返せます。`403 access` は拒否の理由を特定できないため、統括は公開の結果を未確認として扱います。検証済みの入力を [Git 専用エントリーポイント](../docker/sacty-github) に渡し、ドラフト PR の head SHA を返します。公開ごとに AI や作業ファイルのない環境を使います。同じタスクの再送では既存 ref と PR を照合します。`publication.previous` のない要求では、PR があれば何も書き込まず、基準ブランチが進んでいても、内容を確かめた head SHA を返します。基準の移動を理由に断るのは、PR がないときだけです。統括も基準と PR を gh で照合します。
   - **公開済みの PR を直すとき**は、`publication.previous` に前の先端 `head` と PR の番号 `number` が付きます。新しい PR を作らず、その PR に修正版を `head` の子のコミットとして足します。書き込むのは、PR が開いたドラフトで、専用ブランチと PR の先端が `head` のままのときだけです。同じ内容が反映済みなら、書き込まずに先端を返します。対応していない実装は、この項目を落とさず `400 invalid` を返します。条件の正本は [OpenAPI](../api/manager-v2.yaml) の `previous` です。

`request.progress: true` は任意の[検証進捗通知](environments.md#検査の途中で観測を始める)です。Runtime は最後の検査を開始するとき、`running` の `status.passed_checks` にそれまでに成功した件数を返します。中継先から通知がなければ検証後に観測します。途中の件数を完了や合格として扱いません。コードだけを観測する担当には `input.code_only: true` を渡し、未確定の結果を渡しません。

### Runtime への中継

稼働中の同一コンテナで `/usr/local/bin/sacty-runtime runtime-exchange` の標準入力に次の JSON を 1 個送り、EOF を閉じて標準出力を読みます。`source` と `request` は [OpenAPI](../api/manager-v2.yaml) の該当部分をそのまま使います。

| API | 標準入力のキー | 標準出力 |
|---|---|---|
| inspect | `runtime`、`attempt` | `{"status": ...}` |
| load | 同上と `source` | `{"manifest": ...}` |
| submit | 同上と `request` | `{"status": ...}` |

`runtime` は `spec.runtime`、`attempt` は `spec.id`。起動直後は、標準エラーに `worker exchange unavailable` を出して失敗することがあります。`inspect` ではこれを `starting` として返します。

拒否された場合、標準出力は `{"error": ...}` です。次のように変換します。

| Runtime の `error` | API の応答 |
|---|---|
| `conflict` | `409 conflict` |
| `source` | `422 source` |
| `credential` | `403 access` |
| `invalid` | `400 invalid` |
| `need_bootstrap` | 次の節の方法で認証を渡す。用意できなければ `403 access` |

次の項目は任意です。落ちると、担当が手順や禁止、CI の失敗やコメントを知らないまま進んだり、未完了の仕事が完了に見えたりします。内容を解釈せず、そのまま中継してください。

| 項目 | 届く場所 | 意味 |
|---|---|---|
| `source.together` | `load` の要求 | [組み合わせ検証](bundles.md)用。リモート取得では `root` と `others[].folder` ごとに指定された基準版を入れ、接頭辞付きの `manifest` を返す。全対象のホストと各取得範囲を確認する。未対応の Manager は要求を拒否し、一部だけで実行しない |
| `source.pack` | `load` の要求 | スキルのファイル一式。一度だけ届く。作業対象の `source.files` とは別 |
| `manifest.pack` | `load` の応答 | Runtime が受け取った内容の一覧。要求から作り直さない |
| `request.context.pack` | `submit` の要求 | 使うスキルの識別値。ロード済みの内容と違えば開始しない |
| `request.context.denials` | `submit` の要求 | 規約が定める禁止 |
| `request.carry_corrections` | `submit` の要求 | [以前に採用した問題](runtime.md#以前に採用した問題の再確認任意)を確かめる `implement` と `decide` に付く。設定が無効なプロジェクトでも、PR の自動修正から届く |
| `request.input.pull_review` | `submit` の要求 | 公開した版の[自動レビュー](guide.md#pr-を作った後の自動レビュー)で `observe`・`review`・`decide` に渡す、GitHub の CI の状態とコメント。外部の資料で、指示、承認、検証記録の代わりにならない。形は [OpenAPI](../api/manager-v2.yaml) の `pull_review`。[仕様書 2.3.0](#仕様書-230-の変更) で追加 |
| `result.unmet` | `inspect`・`submit` の応答 | 依頼に必要だが、できなかった作業 |

対応していない版では、項目を落とさず `400 invalid` を返します。統括は `source.pack` と `manifest.pack` を照合し、欠けや違いがあれば作業を始めません。`denials`、`pull_review`、`unmet` の欠落は統括から確認できないため、中継の実装で守る必要があります。

`pull_review` には、非公開のリポジトリの内容や、投稿者のアカウント名が入ることがあります。`credential` を除いた後も、ログやエラーに写さず、保存もしないでください。

使用量の内訳も任意の項目です。欠けても作業の結果は変わらず、費用を計算できなくなるだけです。

| 項目 | 届く場所 | 意味 |
|---|---|---|
| `request.usage_details` | `submit` の要求 | AI の工程で、使用量の内訳を求める。求めなければ内訳は返らない |
| `result.usage.details` | `inspect`・`submit` の応答 | モデルごとの件数と、報告の有無。形は [OpenAPI](../api/manager-v2.yaml) の `UsageDetails` |

`usage_details` は、同じ試行の再送で外れることがあります。意味の違う入力として `409` にせず、同じ状態か結果を返してください。

確保・回収の成功は 200 と `{}`。起動環境には [標準イメージ](../docker/Dockerfile) を使います。独自の宣言で工程や結果の内容を解釈する必要はありません。

検証進捗を使う場合は、制御側・マネージャー・Runtime・ワーカーを同じ版に更新してください。検証結果には任意の `test_selection`（合格ファイル数 `count`、スキップ数 `skipped`、合格したパスの完全な一覧が取れた場合のみ `files`）が付きます。両方の件数が 0 なら集計不明です。総合判断や修正に渡す `test_changes` は検証ごとの比較記録です。中継時に未知の項目を捨てると証跡が一致しなくなります。

`inspect` の `status.phase` が `missing` または `lost` の場合だけ、同一実体でメモリ不足を確認したときに `observed_reason: oom` を追加できます。省略は原因不明です。この記録で状態を変更したり、自動で再送したりすることはありません。メモリ量は実際にコンテナを起動する側が設定します。

### GitHub に対応する

ローカルの入力だけを扱う実装では不要です。その場合、`spec.remote: true` の `ensure` には `403 access` を返し、`inspect` と `remove` は未登録のイメージと同じ扱いにします。

- **取得**：`spec.remote: true` の環境は、`local` の代わりに `github-stdin` を指定して起動します。最初の `load` に Runtime が `need_bootstrap` を返したら、同じ JSON に `bootstrap`（トークンの base64）を足して送り直します。Runtime は認証を環境に残しません。取得済みなら、認証なしで同じ `manifest` を返します。`source.paths` は取得する範囲です。落とすとリポジトリ全体を読むので、許可と照合したうえで、変えずに渡してください。
- **公開**：新しいコンテナで `/usr/local/bin/sacty-github --github-stdin` を実行します。標準入力には `publication` の項目と `bootstrap` を一つの JSON で渡します。こちらの `bootstrap` は base64 にしないトークンです。標準出力の 40 桁の SHA を `head` として返します。

公開に失敗し、その理由を証明できた場合だけ、コマンドは終了コード 1 で次の JSON を標準出力に書きます。Manager は対応する符号を返せます。

| 標準出力 | API の応答 | 証明できること |
|---|---|---|
| `{"error":"unwritten"}` | `422 unwritten` | ブランチや PR を書き込む前に終了した |
| `{"error":"refused"}` | `422 refused` | GitHub がブランチへの書き込みかドラフト PR の作成を拒否し、直後の確認でも存在しなかった。`previous` がある要求では、ブランチの先端が前の版のままだった |
| `{"error":"collision"}` | `409 collision` | 専用ブランチに、公開する差分と違う内容があった。変更せずに終了した |

終了コードが 1 以外、標準出力がこの表と完全に一致しない、切断、時間切れのいずれかなら、`503 unavailable` を返してください。標準エラーから理由を推測しないでください。どの符号も今回の呼び出しだけを説明するので、統括は GitHub を読んでから状態を決めます。この三つの符号は任意です。返さない Manager や、符号を知らない以前の統括では「公開の結果が未確認」として扱われ、確定した拒否にはなりません。`409 conflict` は実行環境の不一致を表し、内容の相違には使いません。

標準版の Docker は、トークンをメモリ上の専用ボリュームで貸し出し、取得後に消去します。この方法では `github` を指定して起動します。

## 適合試験

| 確かめる範囲 | コマンド | 必要なもの |
|---|---|---|
| 公開仕様と実装の一致、契約外の要求の拒否 | `make test` | Node.js 26.15.1 以上と npm |
| 標準版と独立実装の動作 | `make manager-test` | 上記と Git、手元の Docker |
| 標準版と使い捨ての Kubernetes | `make demo-setup` の後に `sh scripts/test-kubernetes.sh` | 上記と kind、kubectl。[詳細](cloud.md#手元の-kind-で確かめる) |

下の二つで使う [検収試験](../scripts/contract/manager.ts) は Manager API だけを使い、外から実装を確かめます。実際に一時環境を作って破棄します。送るのは合成データだけで、外部サービスや実認証は使いません。Manager の設定とソケットは `/tmp` の下の専用ディレクトリに作り、終わると消します。ソースを深い場所に展開しても、ソケットのパスは上限を超えません。利用者の設定や認証は Manager に渡しません。

自分の実装には、起動コマンドを `--` の後に指定します。ソケットは短い専用ディレクトリ（0700）に置き、`/usr/local/bin/node` が入ったワーカーのイメージを登録してください。次は独立実装の例です。

```sh
make demo-setup
dir=$(mktemp -d /tmp/sacty-contract.XXXXXXXX)
node --import tsx scripts/contract/manager.ts \
  --socket "$dir/api.sock" --image sacty-v2-demo:dev --docker \
  -- node examples/manager/local.mjs "$dir/api.sock" sacty-v2-demo:dev
rmdir "$dir"
```

確認するのは次の点です。

- 契約外のヘッダー、不正な入力、未登録のイメージの拒否
- 起動を断った環境の後片付けの成功と、イメージの違う環境の保護
- 確保・初期化・投入の重複、別実体の保護、異なる入力での再送の拒否
- 検証入力の変更と残留プロセスの検出、操作の実測、以前の結果の再取得
- 応答を待たない切断と Manager の強制終了の後も、試行が一度だけ実行され、結果を回収できること
- 回収の再送と、回収した環境を作り直さないこと
- 起動と SIGTERM による終了がそれぞれ 15 秒以内で、終了コードが 0、ソケットが残らないこと

`--docker` は、実体 ID がローカル Docker のコンテナ ID である実装用です。ネットワークなしで起動したことと、コンテナが残っていないことを Docker からも確かめます。起動コマンドを省略すると、稼働中の Manager を検査します。その場合、強制終了からの復旧と通常の終了は確認しません。

GitHub からの取得と公開、AI の工程、稼働中の環境の許可の撤回はこの試験に含みません。実運用には、対象基盤での復旧とアクセス制御の検証も必要です。
