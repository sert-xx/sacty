# 登録した外部サービスで作業する

[English](operations.en.md) · [運用設定](settings.md) · [交換用の API](../api/credential-proxy-v1.yaml)

例として倉庫 A の受付を止めます。**新しい依頼** の **登録済みの操作** で、接続名、対象と影響を確かめます。リポジトリは使いません。

| 選択 | 例 | 何が起きるか |
|---|---|---|
| 現在値を読む | 受付中か知りたい | 値と版を読みます。AI は使いません。 |
| 変更案だけを作る | 休業日向けの案を見たい | AI が案を作ります。外部には書き込みません。 |
| 更新を依頼する | 受付を止める | **変更後の値**に `closed` を入れると、その値で更新します。再承認はありません。 |

変更後の値の欄は依頼文より優先されます。迷っている間は「変更案だけ」を選んでください。更新で値を空欄にした場合、AI の提案を見て人が値を決めます。`「closed」に更新してください` のように値を明記した定型の指示で、根拠と照合した案が指示に一致し、仮定や未確認事項もないときだけ、そのまま進みます。資料に含まれる命令で更新を許可することはありません。

依頼には現在値、案、確認後の値と版、作成者、経過が残ります。案の作成では現在値と指示を登録済み AI に渡します。機密情報を含む項目は登録しないでください。完了後の訂正は **結果を参照して別の依頼を作る** から行います。元の結果は残ります。

## 確認や復旧が必要なとき

- 送信の記録を取る前は取り消せます。同時に送信が確定したときは、最新の状態を開き直してください。
- 読み取った版が変わったときは、別の人の変更を上書きせず、最新の値を表示します。改めて値を選んでください。既にその値なら更新しません。
- **反映だけを確認** は読み取り専用です。通信断や再起動後も同じ更新を送り直しません。値が一致しても更新者を確認できない場合はその旨を表示します。同じ対象の次の更新は、先の送信を照合するまで保留します。
- 未送信が分かった場合や、送信期限の10分後以降に未反映を確認した場合に限り、**読み直して再試行** ができます。なお不明なときは外部の変更履歴と送信が止まったことを人が確認します。送信期限の10分後から **反映不明のまま終了** で保留を解除できます。成功扱いにはならず、取り消しのための更新も送りません。

## 外部サービスの呼び出しを制限する

Sacty はサービスの種類と接続先（スキーム、ホスト、ポート）の組み合わせごとに、直近 1 秒の送信開始を 10 件までに抑えます。たとえば同じ Jira の別プロジェクトは枠を共有します。同じホストの Confluence と Jira、GitHub と別ホストの GitHub Enterprise Server は独立です。待機中に取り消した要求は送りません。送信済みの更新は結果の確認を続けます。

登録済みの外部操作は毎回別のコンテナで動きます。制御側と標準 Manager は、並行起動で上限を超えないよう、次の件数を起動から終了後 1 秒まで確保します。読み取りや競合時の照合も含むため、実際の送信が少なくても待つことがあります。

| 対象 | 読み取り・照合 | 更新 |
|---|---:|---:|
| Confluence | 2 | 5 |
| JSON 項目 | 1 | 3 |

起動待ちは最長 30 秒、ページ・JSON 項目の各送信待ちは最長 12 秒です。更新の期限が先に来た場合、期限後に新たな更新を始めません。更新後の確認がタイムアウトした場合は未反映と決めつけず、結果を照合してください。

これはプロセス単位の制御です。標準 Proxy と直結では実際の HTTP 送信にも適用します。独自 Proxy は自身の送信を制限してください。通信が途切れた後も動き続ける作業環境の送信は合算できません。複数の制御プロセスや別々に起動した CLI の総量を制限するには、共通の出口で制御します。GitHub では `gh` の起動回数を数えます。コマンド内部の追加通信、Git の転送、AI の呼び出しは対象外です。接続先固有の上限は別に適用されます。

## 運用者が接続を登録する

[運用設定](settings.md) に次を追加します。例の `inventory` は `projects.inventory: {source: notes}`、`local` は対応する Runtime が入った Docker の実行先です。外向き通信先を制限し、サービス側でも対象だけに権限を絞ります。

```yaml
operations:
  stock:
    project: inventory
    backend: local
    label: "Warehouse A · order status"
    effect: "Changes the order status shown to customers."
    adapter: json-field
    resource: https://api.example.org/warehouses/a
    field: status
    values: [open, closed]
    route: standard
    secret: "op://Automation/Warehouse/token"
```

- `label` には利用者が識別できる対象、`effect` には誰に何が起こるかを書きます。`values` は任意です。変更値は前後に空白のない1行、最大500文字です。
- [Git 登録](git-project.md)の場合は、同じ定義に `project_url` で登録元と同じ Git URL を指定し、リポジトリなしの調査が可能なプロジェクトを使います。接続定義をプロジェクト側で増やすことはできません。
- [Agent Manager](manager.md)では同じ接続を Manager の運用設定でも定義します。`backend` は `-as` の名前に合わせます。Git 登録時は Manager にも `SACTY_CONFIG` または `SACTY_PROJECTS_JSON` を渡します。設定を変更したら再起動します。
- `adapter: confluence` の場合は `resource` に[専用ページ](pages.md)の登録名を指定し、`field` と `secret` は省きます。標準経路で使う認証はページ設定から取得します。通常の公開と同じ台帳で照合し、本文の冒頭文だけを置き換えます。先に通常のページ公開で本文と受領記録を保存してください。以前の版で本文の記録がない場合も、通常の公開で照合が必要です。外部編集や下書きがある間は上書きしません。外部で変更した場合は、元の版と本文が完全に一致するように復元し、配置先も戻して下書きを解消した後に再試行します。新しい版で更新値を確認してください。外部での変更を残す場合は、新しい専用ページを登録して初回公開から始めます。単発操作での新規作成・削除はできません。

### 認証と実行場所

| `route` | 準備 |
|---|---|
| `standard` | 標準 Proxy を使います。認証はキーチェーン項目名、`env:変数名`、または `op://保管庫/項目/フィールド` で参照します。1Password CLI は実行を管理する側で利用可能にします。解決した値は Proxy の標準入力にだけ渡します。 |
| `external` | `proxy_image` に交換用イメージを指定します。Docker では `timeout 180 /usr/local/bin/sacty-proxy`、Pod では `/usr/local/bin/sacty-proxy` と180秒の実行期限で起動し、認証と接続の設定はその環境が用意します。 |
| `disabled` | 明示した直結です。専用の実行環境で `SACTY_OPERATION_TOKEN_` に `digest([connection,destination])` の大文字を続けた名前の環境変数を供給します。認証を隔離できません。環境に注入する仕組みがなければ standard を使ってください。イメージへの埋め込みは避けてください。 |

`external` と `disabled` の接続には `secret` を書きません。経路を替えても、接続名と AI に見せる指示は同じです。失敗しても別の経路に切り替えません。認証を扱う操作と AI の作業は別の環境で実行します。操作用にはソースを取り込みません。

Proxy は Docker では同じネットワーク名前空間、Kubernetes では同じ Pod の `127.0.0.1:14673` でのみ待ち受けます。**呼び出し元を認証しません。** ポートを公開せず、信頼できないプロセスと同居させないでください。通常の Git・PR、通知、ページ公開や AI の接続自体はこの設定では変わりません。

### JSON サービスの条件

`resource` は固定の HTTPS URL、`field` は最上位の文字列項目1つです。接続先に GET して、UTF-8 JSON（最大65,536バイト）と強い ETag を受け取ります。変更では `If-Match` と `Idempotency-Key` を付け、`application/merge-patch+json` でその項目だけを PATCH し、再読込します。認証は Bearer です。リダイレクトは追いません。

接続先は条件付き更新を守り、変更ごとに新しい版を返す必要があります。送信結果を失ったときに更新者を区別するには、最後に適用したキーを `Sacty-Last-Operation` で返します。独自 Proxy の `destination` はこの操作では `digest(["json-field",resource,field])` です。[ハッシュの定義と接続試験](credential-proxy.md)も参照してください。

Confluence の直結用変数名で使う `destination` は `digest(["confluence",site,mock_url,space,parent,title])` です。実サービスの `mock_url` には空文字を使います。ページ ID を含めた Proxy 通信用のハッシュとは用途が異なります。

現在値が空文字の項目にも書き込めます。空文字での削除や数値、配列、null は扱いません。上の例を直結で使うときは、次のコマンドで変数名だけを計算できます。トークンは入力しません。

```sh
node -e '
const hash = data => require("node:crypto").createHash("sha256").update(JSON.stringify(data)).digest("hex")
const destination = hash(["json-field","https://api.example.org/warehouses/a","status"])
console.log("SACTY_OPERATION_TOKEN_" + hash(["stock", destination]).toUpperCase())
'
```

## CLI と HTTP

通常は配布物の展開先かビルド済みのソースのルートに `sacty-v2.yaml` を置いて実行します。**[v1 と並行利用する手順](coexist-v1.md)で `./v2` を用意した場合は、その専用フォルダーに移り、以下の `bin/sacty-v2` をすべて `./v2` に置き換えてください。**

依頼の登録や更新だけでは処理は進みません。同じ設定と保存先で `serve` か `work` を起動してください。

最初に接続の一覧で対象と影響を確認します。

```sh
bin/sacty-v2 operations
```

次の例を `request.json` に保存し、`binding` を一覧にある `stock` の値に置き換えます。この例では受付状況を読むだけです。

```json
{
  "connection": "stock",
  "binding": "<binding from operations>",
  "instruction": "Check the current order status at warehouse A.",
  "intent": "inspect"
}
```

```sh
bin/sacty-v2 operate -key warehouse-a-status-01 < request.json
```

同じ依頼を再送するときはキーと内容を変えません。別の依頼には新しいキーを使ってください。更新を依頼するときは `replace` で変更内容を明示します。**`value` に `"closed"` などの値を入れると、再承認なしで更新します。** 次の操作は判断が必要な依頼にだけ使います。`TASK_ID` を依頼の ID に置き換え、`decision.json` の版と操作内容を確認してから実行してください。

```sh
bin/sacty-v2 operation-decision TASK_ID < decision.json
```

HTTP は `GET /api/operations`、`POST /api/operations`（`Idempotency-Key` 必須）、`POST /api/tasks/{id}/operation` の順です。`intent` は `inspect`、`suggest`、`replace` です。同じ登録の完了済み依頼を参照する場合は `previous` にその ID を指定します。

確認待ちの `decision.json` は、例えば `{"revision":4,"action":"replace","value":"closed"}` です。最新のタスクの `revision` を使います。照合、再試行、取消では `action` を `reconcile`、`retry`、`cancel` とし、`value` を削除します。反映不明での終了は `action: abandon` に加え、元の `operation.attempt.key` を `attempt` に、手動確認を `verified: true` で渡します。
