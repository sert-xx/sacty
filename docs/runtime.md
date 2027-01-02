# コンテナ実行契約 v1

このページは工程別の単発ワーカーの契約です。[タスク単位で環境を共有する Agent Manager v2](manager.md)は別契約です。

対象は独自のコンテナ起動 API を使う人。ワークフローから見た操作は準備、照合、開始、破棄の 4 つ。処理内容、受け入れ条件、判定の規則は実行先に置かない。GitHub からの直接取得と公開は扱わない。必要なら Agent Manager v2 を使う。

パスの `/v1` と要求の `version: 1` がこの契約の版。`X-Kouba-*` は公開済みの識別子なので、製品名に合わせて変えない。

`request.discovery`（省略時は無効）は `respond`、`plan`、`implement` のみで使えます。CLI からローカルの標準入出力で `lookup` の `related` を呼び、空白区切りの語を `pattern` に指定します。候補のページは `offset` で続けられます。`respond` では `list`、`search`、`read` と併用できます。計画・実装の候補は工程開始時のファイルと行番号を返し、最新の内容は作業ファイルで確認します。候補の準備に失敗しても計画・実装の通常のファイル操作は維持します。

## 手元で HTTP を経由する

[デモ用クライアント](../examples/sacty-v2.http-demo.yaml) は、同じ端末で別プロセスとして動く HTTP サーバーに処理を依頼します。サーバー側の実行先は Docker です。必要なのは Node.js 26.15.1 以上と npm、Git、手元の Docker、`openssl` です。ローカルの 4780、4781 番ポートを使います。

```sh
make demo-setup
(
  export DEMO_BRIDGE_TOKEN="$(openssl rand -hex 32)"
  scripts/demo.sh bridge -backend local -token-ref env:DEMO_BRIDGE_TOKEN -listen 127.0.0.1:4781 &
  bridge=$!
  trap 'kill "$bridge" 2>/dev/null || true; wait "$bridge" || true' EXIT
  DEMO_API_KEY=synthetic-offline-demo-value bin/sacty-v2 \
    -config examples/sacty-v2.http-demo.yaml -state .local/demo/http-state serve
)
```

`scripts/demo.sh` は呼び出し元の `SACTY_*` を消してから起動します。デモに渡す変数の名前を変えるときは、`SACTY_` で始めないでください。

ターミナルの `Sacty bridge` は実行 API のアドレスです。ブラウザーでは `#key=` を含む操作画面の URL を開き、在庫のデモを実行します。端末で Ctrl+C を押すと両方が終了します。起動に失敗したときはポートを確認してください。試験用の値を実際のプロバイダーには使いません。

## 接続

付属の[参照サーバー](../apps/manager/src/bridge/server.ts)は `sacty-manager bridge` で起動する。`sacty-v2 bridge` も同じサーバーを起動し、同じディレクトリに同じ版の `sacty-manager` が必要。処理を任せる `-backend` には `workspace: task` のない `docker` か `kubernetes` を指定する。`-token-ref` の既定は `env:SACTY_V2_BRIDGE_TOKEN`、トークンは 24 文字以上。`-listen` の既定は `127.0.0.1:4781`。

[クライアント](../packages/execution/src/http/attempts.ts)の設定は `backends.<name>.kind: http`。実行先のベース URL の後に以下を付ける。TLS を使用し、開発時のループバックだけ HTTP を許可する。リダイレクトは追わない。サービスは設定で許可した一つのイメージと一つのバックエンドだけを扱う。`bridge` 自体はループバックで待ち受ける。別ホストで使用する場合は、信頼する TLS 終端の内側に置き、プロキシで要求の本文、認証ヘッダー、応答を記録しない。

全リクエストに `Authorization: Bearer <実行先専用トークン>`、`X-Kouba-Stage`、`X-Kouba-Image`、`X-Kouba-TTL` を付ける。TTL は 5〜7500 秒。本文がある場合は `Content-Type: application/json`。応答は 75 秒以内、`DELETE` は 25 秒以内に返す。試行 ID は暗号学的乱数 16 バイトを小文字の 32 桁の 16 進数にしたもの。タスクやプロジェクトの名前は使わない。

| メソッドとパス | 操作 | 成功 |
|---|---|---|
| PUT /v1/attempts/{id} | 本文は id、stage、image、ttl_seconds の 4 項目だけ。ヘッダーと照合して資源を準備する。重複準備では既存の資源を維持 | 204 |
| GET /v1/attempts/{id} | 状態を取得。存在しない場合も明示的に missing を返す | 200 と Status |
| POST /v1/attempts/{id}/start | Request を標準入力で送信する。切断後も処理は継続。同一 ID では最初の 1 回だけ実行 | 200 と Status |
| DELETE /v1/attempts/{id} | 自分が作成した資源を破棄。既に存在しない場合も成功 | 204 |

認証失敗は 401 または 403、別所有者や工程・期限の不一致は 409、無効な入力は 400、一時障害は 429 または 5xx。起動設定に修正が必要なときは 422 と `{"code":"image"}` を返す。通常の code は image、permission、configuration。サービスを伴う `/start` だけは、接続設定の不備でワーカーへ送っていないことを保証できる場合に限り `422` と `{"code":"not_dispatched"}` も返せる。任意のエラー文を送らない。実行状態が不明なときに missing を返さない。無関係な 404 は契約違反として扱う。

## 状態と結果

`Status` は `{"id":"…","phase":"running"}` の形。phase は missing、starting、ready、running、finished、lost のいずれか。finished のときだけ result がある。起動失敗、期限超過、処理の成否を取得できないままの消失は成功と扱わない。finished の結果は DELETE または有効期限まで保持する。

データ構造の正本は[要求と結果](../packages/contracts/src/job.ts)、[提案・観測・総合判断](../packages/contracts/src/policy.ts)。工程ごとの制約は[要求の検査](../packages/domain/src/job/request.ts)と[結果の検査](../packages/domain/src/job/result.ts)にある。入力は最大 64 MiB、応答は最大 12 MiB。ソースは `files` に全件を入れ、Agent Manager v2 専用の `workspace` は付けない。通常ファイルのバイト列は JSON の base64、実行権限は executable。変更は相対パスをキーとする差分で、`{"file.txt":null}` が削除、`{"file.txt":{"data":""}}` が空の通常ファイルを表す。`data` の省略や null は無効。HTTP サーバーは本文をアクセスログ、キュー、エラー本文にコピーしない。受け取る実行先はソースと一時的な AI 資格情報を扱える信頼された環境に限定する。認証参照を解決する機能は制御側にある。

`review` と `observe` は `input.lens` に `acceptance`、`scope`、`maintenance` のどれか 1 つを指定し、`decide` には指定しない。`input.patch` は削除した内容を含む全差分で、1 バイト以上 2 MiB 以下。120 KiB を超えた場合、ワーカーは差分をソースとは別のガイドに置き、そのパスを担当に渡す。`input.evidence` は正常終了した検証記録を 1〜8 件含める。承認済み提案があれば、その条件と `input.criteria` を一致させる。プロジェクトで送信範囲を明示した場合、3 工程の `input.source_paths` にその指定を渡す。参照サーバーとワーカーは不整合な要求を開始前に拒否する。すべての検証コマンドが同じ差分に対して実行されたことは制御側でも確認する。

公開した版の[自動レビュー](guide.md#pr-を作った後の自動レビュー)では、この 3 工程に `input.pull_review` も渡す。内容は公開した先端の `head`、GitHub の CI の状態 `ci`、コメント `comments`。外部の資料なので、指示、承認、検証記録の代わりにしない。ほかの工程、`input.code_only` の観測、反例探索に渡した要求は拒否する。

制御側とワーカーは同じ版にそろえる。独自 API が工程名を列挙する場合は、[`Stage`](../packages/contracts/src/policy.ts) のすべて（`choose`、`respond`、`plan`、`replan`、`implement`、`verify`、`review`、`observe`、`decide`）を含める。試行 ID は観点や担当ごとに異なる。タスクや工程名だけでコンテナを再利用しない。

| 工程 | 入力と応答 |
|---|---|
| `respond` | 読み取り専用で `input.mode` と固定資料 `input.references` を使い、[回答または開発提案](../packages/contracts/src/policy.ts)（`Deliverable`）を `result.response` に返す。ファイルの変更は受け取らない |
| `plan` | `input.can_split` が真なら、提案の `parallel` で独立した方針の分担を選べる |
| `implement` | 分担時は `input.part` が 1 始まりの担当番号。成果の統合と再検証は制御側が行う。単独の初回で `input.can_report_dependency` が有効な場合、変更を作る前に `question` で利用者に選択を求められる。240 文字以内とし、技術上の依存を示す `dependency` や差分とは併用できない |
| `observe` | `input.candidate_digest` と 1 観点を指定する。`observation` は要約と最大 3 件の指摘。著者見解・他の観測・過去の判定は付けない |
| `decide` | 同じ版の `input.reports` 全件を渡す。`judgment` は `pass`、`change`、`unsure`、`needs_check` のいずれかと次の行動、報告の各番号に対する採否と理由を含む。採否漏れ・重複・旧版は受け付けない |

### 検証する作業環境

作業環境のある依頼では、`plan`、`decide` と、`input.mode` が `ask` か `plan` の `respond` に `input.environment` を渡します。内容は環境の名前 `name` と、登録があれば道具と版の `tools` だけです。ほかの工程に渡すと拒否します。

- 値は運用者の登録で、実際に測った版ではありません。
- 依頼が求める動作先と違うと担当が判断したとき、提案は `question`、総合判断は `unsure` で人に尋ねます。`tools` がないことや、版が不明なことだけでは尋ねません。違いに気付くかは担当の判断によるので、必ず止まるとは限りません。
- 受信側は未知の項目を拒否します。作業イメージ、実行先（`bridge`、Agent Manager）、制御側の順に更新してください。

### AI の提供元を使えないとき

`problem.code` の次の 4 つは、理由が確定したときだけ返します。同梱のワーカーは、固定した版の CLI が最後に報告した失敗のうち、合成した応答で確かめた形だけを読みます。

| 符号 | 条件 | Claude Code で読む形 | Codex CLI で読む形 |
|---|---|---|---|
| `provider_missing` | 担当の CLI がイメージになく、起動していない | 起動の失敗 | 起動の失敗 |
| `provider_auth` | 認証情報が無効か、期限が切れている | API キーとログイン | ログインを更新できない（期限切れか使用済み） |
| `provider_quota` | 契約の利用上限に達したか、残高が足りない | API キーの残高不足、ログインの 5 時間か週の上限 | 個人契約（Free、Plus、Pro）のログインの上限 |
| `provider_model` | 指定したモデルを、そのログインでは使えない | ログインで使えない Opus | なし |

- 一時的な混雑、組織や安全上の拒否、理由が確定しない失敗には使いません。モデルが存在しないのか、使う権利がないのかを CLI が区別しない場合も同じです。これらは `auth`、`limit`、`cli` などで返します。
- **Claude Code のログインの上限は、5 時間か週の枠を使い切ったと CLI が失敗の直前に知らせたときだけ、`provider_quota` で返します。** 一時的な混雑、追加の利用枠や組織の支出上限に触れた知らせ、知らせがないか読み取れない場合は、`limit` で返します。実際のサービスが同じ知らせを返すかは確かめていません。
- ログインの Claude Code は、途中の作業も出力します。同梱のワーカーは 1 行ずつ読み、使用量を含む最後の報告、上限の知らせ、CLI の短い診断文だけを残します。途中の応答や、読んだファイルの内容は、結果にも記録にも入れません。
- API キーと Bedrock の Claude Code は、最後の報告だけを出力します。前後に別の文が混じった出力は、成功として扱いません。終了コードが 0 なら `invalid_output` で返し、使用量は報告なしとします。
- **Codex CLI の API キーの上限と残高不足は、`limit` で返します。** 組織が決めた支出上限と区別できることを確かめていません。
- Codex CLI のログインで指定のモデルを使えない場合は、`cli` で返します。CLI は提供元の文をそのまま写すだけで、理由を示す独自の項目がありません。文にあるモデル名が指定と同じでも、`provider_model` にはしません。
- コマンドかスキルの補助が途中で動いた可能性があれば、外部への影響が分からないため、理由が確定しても `auth` か `limit` で返します。Codex CLI では、ほかの MCP の道具や判別できない操作も同じ扱いです。例外は `respond` で使う内蔵の `lookup` だけです。固定した資料の写しを読むだけなので、影響に数えません。
- Bedrock と OpenAI 互換の接続先は対象外です。CLI の版を替えると、`auth`、`limit`、`cli` に戻ることがあります。

指定と違うモデルだけで作業したことを CLI が示した場合は、`unexpected_model` を返して成果を採用しません。モデル名の報告がない場合や、指定のモデルに加えて別のモデルも使われた場合は、違いとして扱いません。

### 使用量の内訳（任意）

AI の工程の要求に `usage_details: true` があれば、`result.usage.details` に[モデルごとの件数と報告の有無](../packages/contracts/src/usage.ts)を返します。

- 求められなければ返しません。`verify` では求めることも返すこともできません。
- 工程が失敗しても、CLI が報告した分は返します。報告がない件数は省き、0 で補いません。
- `model` は CLI が報告した名前です。報告がなければ省き、指定したモデルで埋めません。同梱のワーカーは、次の場合だけ名前を替えます。

  | CLI の報告 | `model` |
  |---|---|
  | Claude Code が、日付付きなどの名前に正式な名前を添えた | 正式な名前。同じモデルの件数は 1 件にまとめる |
  | Codex が途中で別のモデルに替わり、件数を分けられない | `mixed:` に続けて、使われた可能性のあるモデル。長すぎるときなどは `mixed` だけ |
  | 名前に AWS のアカウント番号か ARN が入っている | `private-model` |

  `mixed` と `private-model` には単価がないため、金額は不明になります。指定したモデルの単価では計算しません。
- 同じ試行の再送で `usage_details` が外れることがあります。違う要求として拒否せず、同じ状態か結果を返します。
- 対応していない実行先は、項目を捨てずに 400 を返します。

### 必要な作業ができないとき

| 場面 | 返し方 |
|---|---|
| 依頼に必要な外部照会などができない | `result.unmet` に、使えない機能 `feature`、必要な理由 `reason`、確認できたこと `done`、残りの作業 `remaining` を 1〜32 件で示す。`choose` と `verify` では使えない |
| 適合する作業環境がない | `choose` の `choice.name` を空文字にし、登録または確認が必要なものを `choice.missing` に 1〜32 件で示す。環境を選んだときは `missing` を付けない |
| 変更してよい場所が複数あり、どこを変えるか依頼から決まらない | `input.places` がある `choose` では、対象と判断した `path` を `choice.places` に書く。決まらなければ空配列とし、`choice.name` も空文字にする。`input.places` がなければ付けない |

- `unmet` があるとき、その工程の通常の成果は省略できます。付けた場合も未検証の途中経過で、完了の根拠にはなりません。
- `unmet` は `problem`、`question`、`dependency` と同時に返せません。
- `remaining` は、人が回答するときに読む文です。`done` を見なくても分かるように、対象の名前や番号も書きます。人がすでに答えた対象は含めません。
- 依頼の答えに影響しない不明点は、これまでどおり `respond` の `unknowns` に書きます。

### 任意の操作比較

[比較を有効にした開発](comparison.md)で使います。制御側・ワーカー・中継先を合わせて更新してください。

1. `observe` の `input.lens=counterexample` では `input.probe_guide` に沿い、`observation.summary` と `observation.probe_input` を返します。後者はJSONオブジェクトを表す文字列、適切な操作がないときは空文字です。採否や実行コマンドを提案できません。
2. `verify` の `input.mode=measure` では、資格情報なしで登録済みの `checks[0]` に `request.probe_input` を標準入力で渡します。原版と候補は別々の依頼です。結果の `sample` は `key`、`status`、成功時の `value` から成ります。[Sample の定義](../api/manager-v2.yaml)を参照してください。`key` は `["measure", 実行ID, コマンドの配列, probe_input]` を空白なしの JSON にした SHA-256 の 16 進数で、[sampleKey](../packages/domain/src/job/sample.ts) と同じ値です。通常検証や途中経過の代わりには使えません。
3. `decide` が受け取る `input.comparison` は実測の抜粋です。`comparison-1` への応答が必要です。`judgment.repair_from` は `input.repair_bases` に含まれる起点、`watch` は修正対象とした出力の末端を示す JSON Pointer の配列、`reconsider` は `input.repeated_sample` が真で `comparison-1` を `dismiss` とする場合に限り必須で、現行の原文からの引用です。それ以外は順に `current`、空配列、空文字です。

### 以前に採用した問題の再確認（任意）

[修正の引き継ぎ](corrections.md)が有効な依頼と、[PR の自動修正](corrections.md#pr-の自動修正で採用した問題)を始めた依頼で使います。どちらでもなければ、次の項目をどれも送りません。**Git の URL で登録したプロジェクトの新しい開発の依頼では、統括があれば設定なしで有効になります。**

| 項目 | 契約 |
|---|---|
| `request.carry_corrections` | `implement` と `decide` で `true`。最初の実装から付く。設定が無効なら、PR の自動修正の実装から付く。ほかの工程の `true` は拒否する。[Agent Manager v2](../api/manager-v2.yaml) でも同じ |
| `input.reports.earlier` | `decide` だけ。以前の問題を1〜6件含む。該当がなければ報告を省く。`carry_corrections` のない要求では拒否する |
| `input.prior_decisions[].revision` | 判断を保存した時点の依頼の版 |
| `judgment.responses[].use` | `earlier-*` に限り、`keep`（今回は解消。今後も守る）も選べる |

```json
{
  "lens": "earlier",
  "digest": "今回の判断対象の識別値",
  "summary": "以前の総合判断で修正対象とし、今も有効な取り下げがない問題は 1 件です。",
  "signals": {
    "earlier-1": {
      "file": "decision-1",
      "line": 1,
      "fact": "同じ予約を再送すると、先の予約が消える。",
      "impact": "予約が1件のまま残る。",
      "uncertainty": "総合判断 1 の修正 1。今回の差分に残るかは未確認です。"
    }
  }
}
```

- `file` と `line` は、問題を採用した記録と、その中の修正の番号です。ソースの位置ではありません。`decision-1` は 1 回目の総合判断、`pull-1` は 1 回目の PR の自動修正を指します。`earlier-N` は判断ごとに変わるため、同じ問題かどうかは `file` と `line` の組で見ます。
- 全件に1回ずつ答えます。`pass` で使えるのは `keep` と `dismiss` です。`change` で `fix` とした問題は、[修正](#総合判断から手直しへの引き継ぎ)の `refs` にも含めます。`unsure` と `needs_check` での `dismiss` は確定せず、次の判断でもう一度尋ねます。上限を超えた件数は `summary` に入り、合格を妨げません。`pull-*` の問題は先に入れ、上限を超えて採用しないので、漏れません。
- 実装と再計画には、有効な問題を `input.repair` の文章に加えて渡します。観測と検証には渡しません。
- Agent Manager v2 の OpenAPI による構文検査で分かるのは、`carry_corrections` の型と `true` を付けられる工程までです。`input.reports.earlier` があるのに `true` がない要求は構文検査を通り、標準 Manager と Runtime が開始前に拒否します。
- 受信側は未知の項目を拒否します。作業イメージと実行先（`bridge`、Agent Manager）、制御側、設定の順に更新してください。Git の URL で登録したプロジェクトには設定の段階がなく、制御側を更新した後に受け付けた依頼から項目を送ります。未対応の版は最初の `implement` を処理せずに拒否し、依頼は「実行先の応答が契約に一致しません」などの表示で止まります。独自の中継で項目を削って通さないでください。

### 総合判断から手直しへの引き継ぎ

`input.prior_decisions` は総合判断専用です。作者は現在の条件・回答・差分・検証結果と、採用された修正を受け取ります。理由を含む利用者向けの `action` や観測の自由文をそのまま転送しません。例外は `unsure` の `action` です。`answer` か `revise` で答えると、質問として回答と組で `input.answers` に入り、作者や観測を含む後の AI 工程に渡ります。[修正の引き継ぎ](corrections.md)の有無は問いません。質問がないときの `revise` の `question` は「修正の依頼」という見出しです。`answer` が不具合の報告か、望む結果かは示しません。`input.references` の本文にある「人の補足」も同じです。統括の引用は文字の一致だけを確かめるので、`input.repair` が報告を条件として引用することもあります。付属ワーカーは、実際に依頼や条件に反するときだけ直すよう作者に伝えます。

作者が差分を変更しなかったときは、その `summary` を、総合判断の `input.author_note` に「差分を変更しなかった理由「…」」の形で渡します。差分を変更したときの `author_note` は、今までどおりその版の報告です。項目の追加はないので、中継の更新は要りません。

`change` の新規応答には、問題単位の `judgment.corrections` が必要です。例は同じ事象を二つの観点が指摘した場合です。

```json
{
  "verdict": "change",
  "action": "荷札の変更で領収書まで番号が先になりました。領収書の順序は維持します。",
  "responses": [
    {"ref": "maintenance-1", "use": "fix", "reason": "領収書でも同じ関数を呼びます。"},
    {"ref": "scope-1", "use": "fix", "reason": "変更の依頼は荷札だけです。"}
  ],
  "corrections": [{
    "refs": ["maintenance-1", "scope-1"],
    "basis": "regression",
    "source": "領収書の先頭は氏名でした。",
    "example": "田中、番号12の領収書が12 / 田中で始まる。",
    "expected": "荷札を番号順にしたまま、領収書を田中 / 12で始める。"
  }]
}
```

- `refs` は今回の `fix` 全件を全体で各1回だけ含めます。統括自身が発見した問題は空配列にします。
- `basis` は明示条件の `explicit`、目的に不可欠な `necessary`、退行の `regression` のいずれかです。前二者の `source` は現在の依頼・条件・回答・規約から連続した原文を引用します。退行では以前の具体的な結果を書きます。`source`、`example`、`expected` はそれぞれ1〜240文字です。
- ほかの結論ではモデルは空配列を返します。ワーカーの転送・永続化では空の `corrections` を省略できます。`change` を自由文だけで返す実装は使えません。

付属ワーカーは各コマンドの標準出力と標準エラーを受信順でまとめる。12,000 バイトを超えたら `truncated: true` とする。通常は先頭と末尾を保存し、中間の省略を `…` で示す。終了コードの欠落や出力回収の失敗は、ログの省略とは区別して検証未完了とする。

Vitest が成功し、全出力が 1 MiB 以内で、合格ファイル一覧をソースと照合できた場合は、中間の検査結果や警告を残すために一部の進捗を `合格12行省略` のようにまとめる。スキップを含む行はまとめない。それでも上限を超えるときは同じ範囲の先頭と末尾を保存する。`test_selection` は集約前の出力から作る。記録に必ず残す必要がある検査は独立したコマンドに分け、終了コードでも成否を示す。

### 検証結果の例

```json
{
  "id": "00000000000000000000000000000001",
  "phase": "finished",
  "result": {
    "checks": [
      {
        "command": ["node", "--test"],
        "exit": 0,
        "output": "3 tests passed",
        "truncated": false,
        "duration_ms": 120
      }
    ],
    "usage": { "input_tokens": 0, "output_tokens": 0 }
  }
}
```

検証コマンドは依頼の順に実行し、通常は最初の失敗で打ち切る。`collect_failures: true` を指定した検証では、終了コードが非ゼロでも後続を実行して全コマンドの結果を返す。コマンドが起動できない場合や実行環境の異常は直ちに `problem` で返す。終了コード `exit` は 0〜255 の整数で必須。先行するすべての検査が成功した場合のみ、最後の検査と並行してコードの観測を始められる。総合判断は全コマンドの一致と成功が必要。出力の回収に失敗した場合は `checks` の代わりに `problem` で異常を返す。終了コードが未取得のまま 0 を補わない。

## 既存のコンテナ API に載せる

1. 権限を落とした専用コンテナを作り、`/usr/local/bin/sacty-runtime serve ID STAGE TTL` を起動する。作業用の一時領域は通常 `/tmp` のみでよい。ホストの作業パス、Docker ソケット、クラスタのサービスアカウントをコンテナ作成時に渡さない。原則として資格情報も渡さない。[実行環境の Codex 接続](configuration.md#実行環境の-codex-接続を使う)を明示して専用環境を用意する場合だけ、起動前にその接続を設定する。
2. コンテナ内で `/usr/local/bin/sacty-runtime status` を実行し、標準出力を読む。標準エラーに `worker exchange unavailable` を出して失敗する間は starting。コンテナが停止した場合は lost。自動再起動・ジョブ再試行を無効にする。
3. ready を確認したら、`/usr/local/bin/sacty-runtime start` を実行し、Request を標準入力に流して閉じる。起動の記録やコンテナのログに値を含めない。再送されても同じコンテナを使う。
4. 結果の採用後に、試行 ID と不変の資源 ID の両方を確認して削除する。制御側の切断はキャンセルとみなさない。実行期限を過ぎた資源の回収を運用に含める。

## Kubernetes の準備

`kind: kubernetes` では、明示した `kube_context` と `namespace` に試行ごとに 1 個の Pod を作る。`workspace: task` を指定した Agent Manager v2 では、依頼ごとに 1 個になる。進行役、`bridge`、Manager のうち Pod を作るものを置く端末で、kubectl がそのコンテキストを使えるようにする。Docker のソケットやワーカーから Kubernetes API への接続は不要。イメージは実行先で取得できるレジストリに用意する。

1. 他のワークロード、資格情報、権限の強いサービスアカウントを置かない専用 namespace を作る。Pod を作成可能な主体には、マウントを通じて同じ namespace の Secret を取得できる可能性がある。[Kubernetes の RBAC 運用指針](https://kubernetes.io/docs/concepts/security/rbac-good-practices/#workload-creation)
2. [Role の例](../examples/kubernetes/controller-role.yaml) を専用 namespace に作成し、運用側で選んだ制御用主体だけを RoleBinding で指定する。pods の get、create、delete と pods/exec の get、create が必要。Manager から公開する場合は、残った公開用 Pod を回収するため pods の list も使う。実行イメージや Pod の許可条件はクラスタ側でも制限する。[権限とサブリソース](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)
3. [検証 Pod 用の NetworkPolicy](../examples/kubernetes/verify-isolation.yaml) を同じ namespace に適用する。対象は `workspace: task` を指定しない実行先の検証 Pod だけで、下の表のラベルで選ぶ。どの Pod のラベルとも一致しないポリシーはエラーにならず、通信も止めない。書き換えたら `kubectl get pods -l 'app.kubernetes.io/managed-by=sacty-v2,sacty-v2/stage=verify'` に検証中の Pod が出ることを確かめる。通信制御に対応したネットワークプラグインが必要で、他のポリシーが同じ Pod に通信を許可している場合はそちらも有効になる。AI 工程の通信制限は利用するモデルの接続先に合わせて別途用意する。[NetworkPolicy の仕様](https://kubernetes.io/docs/concepts/services-networking/network-policies/)

すべての Pod に `app.kubernetes.io/managed-by: sacty-v2` が付く。用途は `sacty-v2/stage` で見分ける。

| `sacty-v2/stage` | Pod の用途 |
|---|---|
| `verify` などの工程名 | 工程別の試行 |
| `workspace` | Agent Manager v2 の作業環境。AI と検証が同じ Pod を使うため、検証だけの通信は止められない |
| `publisher` | GitHub への公開 |

コンテキストの指定とイメージ名の例は [設定例](../examples/sacty-v2.yaml) にある。

## 再現試験

どの試験も合成データだけを使い、実プロバイダーは呼ばない。

| 確かめる範囲 | コマンド | 試験 |
|---|---|---|
| HTTP の契約と拒否。コンテナは不要 | `make test` | [サーバー](../apps/manager/tests/bridge/server.test.ts)、[クライアント](../packages/execution/tests/http/attempts.test.ts) |
| 手元の Docker での隔離、重複、再接続、破棄 | `make demo-setup` の後に `SACTY_TEST_DOCKER=1 sh scripts/selected-tests.sh SACTY_TEST_DOCKER` | [Docker](../packages/execution/tests/container.test.ts) |
| 使い捨ての kind での実 Pod | `make demo-setup` の後に `sh scripts/test-kubernetes.sh` | [Kubernetes](../packages/execution/tests/cluster.test.ts)。[必要なもの](cloud.md#手元の-kind-で確かめる) |

`bridge` と実際の Docker をつないだ経路は、[上のデモ](#手元で-http-を経由する)で確かめる。独自の実行先に、そのまま適用できる v1 の検収試験はない。Agent Manager v2 には[適合試験](manager.md#適合試験)がある。

## 外部サービスの呼び出し

この拡張は単発ワーカーと [Agent Manager](manager.md) に共通です。制御側と実行側で [接続名を登録](linked-services.md) した依頼だけが対象です。導入はイメージ、実行先、制御側、運用設定の順で行います。

1. 実行先は `respond` の `request.input.services` から `project`、`name`、`url`、`write` を受け取ります。要求のプロジェクト、接続名、ベース URL を運用者の登録と照合します。登録にない URL を呼び出したり、経路を推測したりしません。GET 以外を許可できるのは `mode: ask` だけです。
2. `standard` の接続がある場合はワーカーとネットワークだけを共有する別コンテナで `sacty-runtime api-proxy 秒数` を起動します。サイドカーの `/tmp` は作業コンテナと分離します。標準 Proxy は `127.0.0.1:14674` で待ち受けます。`external` は環境側が用意したループバックの Proxy、`disabled` は直接送信です。
3. 実行先は、通常の試行を送信する前に、サイドカーと作業コンテナでそれぞれ `sacty-runtime api-setup` を実行し、標準入力に次の構造の JSON を渡します。実行先の内部でのみ渡します。シェル引数、Pod 定義、ログに認証値を書きません。

| 項目 | 意味 |
|---|---|
| `id` | 試行の `request.id`。小文字の 16 進数 32 桁 |
| `expires` | 試行の期限。Unix 時刻のミリ秒 |
| `connections` | 要求の各接続に `route` と、以下の経路ごとの項目を加えた配列 |

標準サイドカーには `standard` の接続だけを渡し、実行先が解決した `authorization` を付けます。ワーカーには全接続を渡し、`standard` なら認証情報を除き、`external` なら `proxy` を指定し、`disabled` で認証が必要な場合だけ `authorization` を付けます。同じ試行の再送で権限の変更や期限の延長はできません。

4. 作業コンテナでの AI の入口は `sacty-runtime api --mcp 試行ID` です。Codex と Claude に同じ `sacty_api` サーバーの `request` を渡します。サービス名 `name`、大文字の `method`、`/` から始まる相対 API パス `path`、必要なら JSON 文字列の `body` を受け取ります。接続先の上書き、リダイレクト、任意ヘッダーは使えません。相談工程にシェルは不要です。
5. CLI を直接組み込む場合は作業コンテナ内で `SACTY_API_SESSION` に試行 ID を指定し、`sacty-runtime api --list` か `sacty-runtime api 接続名 GET /相対パス` を使えます。POST、PUT、PATCH の JSON は標準入力です。応答は `status` と `text` を持つ JSON で、エラー時には終了コードも確認します。
6. Runtime は `result.service_calls` に接続名、HTTP メソッド、ステータスを記録します。未使用は空配列、更新結果が不明ならステータス 0 です。AI の返答から実行記録を生成しません。実行先はこの項目を保存し、応答喪失後も同じ試行の結果を返してください。外部サービスの呼び出しを再現するためにモデルを起動し直してはいけません。

再試行の `request.input.previous_service_calls` には、前回の GET 以外の呼び出しを載せます。空の配列は更新の送信なしを意味します。過去の結果は現在の権限や引用には使えません。エージェントは GET で現状を再確認し、更新済みの内容と残作業を報告します。409 で競合した後の成功は、両方の記録を残します。応答が不明な更新は再送せず、連携先での確認を求めます。

`apps/runtime/src/api/` が CLI、経路と送信、`packages/execution/src/services.ts` が登録の照合と準備、`packages/contracts/src/services.ts` が共通の型です。標準 Proxy は作業環境と一緒に破棄し、独自の Proxy を使う場合は実行環境側でも同じ適用範囲を保ちます。
