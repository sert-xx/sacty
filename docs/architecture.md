# Sacty v2 の設計

依頼の受付から納品までを、1 つのタスク ID で追います。制御側がタスクの状態と証拠を保存し、AI と検証コマンドは、制御側とは別の実行環境で動きます。[検証中に通信できるか](configuration.md#検証中の通信)は実行先の設定で変わります。AI の報告は判断の材料です。状態を進めるのは、制御側の規則と人の操作だけです。

```text
 ブラウザ・遠隔 CLI            手元の CLI
        │ HTTP                    │
        ▼                         │
  sacty-control                   │
  API・画面の配信・進行役         │
        └────────────┬────────────┘
                     ▼
   application  ユースケース ──▶ domain  判断の規則
                     │ ポート
     ┌───────────┬───┴────────┬──────────────┐
  storage     execution   integrations   config・system
  履歴と証拠   実行先      GitHub・ページ  設定・Git・プロセス
                 │ 直接、または sacty-manager 経由
                 ▼
          sacty-runtime  実行環境の中で AI CLI と検証コマンドを動かす
```

## ソースの分け方

`apps/` は個別に配布するプログラム、`packages/` はそれらが共有する部品です。app は別の app に依存しません。

| 場所 | 配布物 | 役割 |
|---|---|---|
| `apps/cli` | `sacty-v2` | コマンド操作。手元の履歴を直接開くか、HTTP API に接続する |
| `apps/control` | `sacty-control` | HTTP API、認証、画面の配信、タスクの進行 |
| `apps/web` | 静的ファイル | Next.js の画面。制御側の API だけを使う |
| `apps/manager` | `sacty-manager` | 実行環境の管理を制御側から分ける。[独自の実装](manager.md)に差し替えられる |
| `apps/runtime` | `sacty-runtime` | 実行環境の中で要求を受け、結果を返す |

| 場所 | 役割 | 依存先の制限 |
|---|---|---|
| `packages/contracts` | 通信と保存で共有する型、厳格な JSON、ダイジェスト | なし |
| `packages/domain` | 合否、次の工程、できる操作などの判断 | `contracts` だけ |
| `packages/application` | 受付、進行、人の操作、公開などのユースケースと、外部へのポート | `contracts` と `domain` だけ |
| `packages/{storage,execution,integrations,config,system}` | ポートの実装と、設定や外部プロセスの扱い | 循環の禁止 |
| `packages/bootstrap` | 設定を読み、ポートに実装をつなぐ。CLI と制御側が共用する | 循環の禁止 |

### 判断とポート

**`domain` は保存も通信もしない関数です。** 例えば [`actions(task)`](../packages/domain/src/task/actions.ts) は人が今できる操作を返し、画面の表示と操作の受付の両方が使います。[`readyToJudge`](../packages/domain/src/task/judgment.ts) は総合判断を始める条件を決めます。

**`application` は、外部とのやり取りを[ポート](../packages/application/src/ports.ts)に限ります。** 実装をつなぐ場所は [`bootstrap`](../packages/bootstrap/src/ports.ts) だけです。CLI の設定確認と Manager はユースケースを通らず、必要な実装を直接使います。

| ポート | 実装 |
|---|---|
| `store`、`proposalRecords` | `storage`。SQLite、PostgreSQL、MySQL |
| `execution` | `execution`。Docker、Kubernetes、Manager、[工程別の HTTP API](runtime.md) |
| `sources`、`diff` | 手元の Git は `system`、GitHub は `integrations` |
| `images`、`contexts`、`projects`、`definitions`、`github`、`pages` | `integrations` |
| `settings`、`secrets`、`compareDecisions` | `config`。設定は起動時に一度だけ読む |

ポートの実装は、秘密や外部コマンドの生の出力を含まない、人が読める文でエラーを返します。

## タスクの進み方

受付時に、基準コミット、規約、実行設定を固定します。設定を変えても進行中の依頼の内容は切り替わらず、[使っていた許可が外れたら止まります](settings.md#変更の効き方)。

進行役は [`step`](../packages/application/src/engine/step.ts) を繰り返します。1 回の `step` が保存する変化は 1 つまでです。

```text
queued ──試行を予約──▶ running ──結果を採用──▶ cleaning ─┬▶ queued   次の工程へ
   ▲                                                      └▶ 人を待つ状態、または完了
   └────────────────────── 人の操作 ─────────────────────────┘
```

- **動かす前に記録する。** 予約と送信の意図を先に保存します。再起動しても、残っている可能性のある環境を探せます。
- **同じ試行 ID で送り直す。** 応答を失ったら同じ要求を再送します。Runtime は 1 つの環境の中で同じ試行を一度しか始めません。
- **まとめて確定する。** 結果、使用量、次の状態、履歴、証拠を 1 回で保存します。別の版や別の試行の結果は採用しません。
- **不明なら止まる。** 実行環境が失われたら、処理が済んだか分からないため自動ではやり直さず、`blocked` で人を待ちます。

### 観測は並行し、判断は待ち合わせる

```text
実装 ─▶ 検証 ─▶ 観測 ┬ acceptance   受け入れ条件 ┐
                     ├ scope        委任した範囲 ├─▶ 総合判断 ─▶ 合格・修正・人に確認
                     └ maintenance  既存の動作   ┘
```

- 3 つの観点は別々の試行です。空いている実行枠の数だけ同時に動き、終わったものから採用します。遅い観測は、ほかの採用を止めません。
- 観測担当は合否を決めません。報告は、観測した版（差分と条件）のダイジェストに結び付けて保存します。
- 総合判断は、同じ版の検証がすべて成功し、3 つの報告がそろってから始まります。[操作の比較](comparison.md)を設定した場合は、その結果も待ちます。差分か条件が変われば、報告を集め直します。
- [検証の途中で観測を始める設定](environments.md#検査の途中で観測を始める)もあります。検証に失敗したら、先行した報告は捨てます。
- 統括を使わない設定では、総合判断の代わりに[各観点の判定を規則で集約](configuration.md#担当とモデル)します。

### 人の判断

| 状態 | 人が決めること | 主な操作 |
|---|---|---|
| `proposal` | 提案どおりに始めるか | `approve`、`revise` |
| `blocked` | 質問への回答、検証の追加、[失敗への対応](guide.md#停止したとき) | 理由に応じて `answer`、`recheck`、`retry`、`revise`、`cleanup` |
| `ready` | 検証済みの版を受け入れるか | `accept`、`revise` |
| `approved` | パッチをどう使うか。[以前の方式の依頼](guide.md#以前の方式で受け付けた依頼)なら、GitHub に公開するか | 以前の方式なら `publish` |
| `publishing` | 公開できたか不明なときの照合 | `reconcile` |
| `published`（PR 方式） | 発行した版を GitHub でマージするか、直すか | `reconcile`、`revise` |

- 操作には、人が見たタスクの更新番号（`revision`）を添えます。タスクが先に変わっていれば競合になり、何も変更しません。
- 人の操作と結果の採用が重なった場合は、先に保存した方が有効です。採用が後なら保存せず、新しい状態を読み直します。
- 実行環境が残っているときの `pause` と `cancel` は、停止の要求だけを保存します。環境は進行役が片付けます。
- 停止と片付け以外の操作では、現在の設定でも許可されているかを確かめます。
- `accept` と `publish` の直前に、検証、判断、差分を保存済みの原本と照合します。
- GitHub の宛先がある開発は、[PR 方式](guide.md#pr-方式で受け取る)で受け付けます。この方式の依頼に `accept` と `approved` はありません。`ready` になると進行役が公開し、`published` の間は PR を読みます。発行した版のマージは、進行役か人の `reconcile` が確かめます。修正が止まっている間は、前に発行した版がマージされたかだけを読み、修正版の承認には数えません。
- 進行役は、PR が下書きの間、発行した版を、上と同じ 3 観点と総合判断で[もう一度レビュー](guide.md#pr-を作った後の自動レビュー)します。このときの観点は 1 つずつ順に調べます。結果は公開の根拠と分けて保存し、公開前の検証、報告、判断、人の回答は書き換えません。採用した問題は別に残し、修正後の総合判断が[すべてに答える](corrections.md#pr-の自動修正で採用した問題)まで合格にしません。
- GitHub を読めなければ、前の記録を残して失敗と印を付け、間隔を空けて読み直します。読めなかったことを、投稿がないことや CI の成功とは扱いません。

### 一覧と状況の API

画面の一覧と同じ内容を、自分のツールから読むときの使い方です。

| API | 返すもの |
|---|---|
| `GET /api/tasks` | 更新が新しい順の配列。最大 500 件。定期的に読むのはこれだけにする |
| `GET /api/older-tasks` | それより前の `{ "rows": […], "next": { "updated": …, "id": "…" } }`。人が求めたときだけ読む |

認証は[起動方法](#2-種類の起動方法)で違います。接続トークンを渡すヘッダーは、手元の `serve` では `Authorization: Bearer`、固定の共有トークンを使うサービスでは [`X-Kouba-Token`](cloud.md#起動と検収) です。[OIDC でログインする構成](oidc.md)はログインした人の要求だけを通し、接続トークンを付けると拒否します。トークンは、URL やコマンドの引数に書かないでください。

次は、`/api/tasks` の最後の行より前から、人を待つ依頼を探す要求です。`updated` と `id` は、最後の行の値に替えます。

```text
GET /api/older-tasks?updated=1767139200000&id=ID&group=attention
```

- **読み始め**　`/api/tasks` が 500 件未満なら、それですべてです。ちょうど 500 件なら、続きがあるかどうかを `/api/older-tasks` で確かめます。
- **`updated` と `id`**　最後の行の値を、必ず組で渡します。最後が `damaged` のある行でも、そのまま使えます。片方だけなら 400 です。両方を省くと、最新の依頼から始めます。
- **`group`**　任意です。`attention`（確認待ち）、`active`（進行中）、`result`（届いた成果）、`closed`（取り消しと、マージせずに閉じた PR）のどれかを渡します。
- **`next`**　あれば、その `updated` と `id` を、同じ `group` と一緒に次の要求へ渡します。1 回に調べるのは最大 200 件、返すのは最大 100 件なので、**`rows` が空でも `next` があれば続きがあります。** 調べ終えたのは `next` の位置までです。`next` がなければ、最後まで調べ終えています。
- 読み進める間に更新された依頼は、先頭の側へ移ります。`/api/tasks` も読み直し、同じ `id` の行は `revision` が大きい方を残してください。
- `damaged` がある行は、保存内容が壊れたタスクです。`group` で絞っても入り、`standing` はありません。

行と詳細（`GET /api/tasks/{id}`）の `standing` は、今の状況を `{ "group": "attention", "code": "proposal" }` の形で示します。`code` の一覧と意味は [`standing.ts`](../packages/contracts/src/task/standing.ts) にあります。

- 区分には必ず `group` を使います。`pull_fix` のように、同じ `code` でも自動で進むか人を待つかで `group` が変わるものがあります。知らない `code` も `group` で扱います。
- `standing` がなければ、以前の版のサービスか壊れたタスクです。どちらも成功とみなさないでください。
- 成果が届いたのは `delivered`、発行した版のマージを確かめたのは `merged` だけです。`pull_ready` は人の確認を待つ状態で、承認やマージの許可ではありません。
- できる操作は `standing` から推測せず、詳細の `actions` で決めます。参照元が使えなくなったことは一覧では分からないので、詳細の `source_warning` を優先します。

## 保存と同時実行

[1 回の保存](../packages/storage/src/store.ts)は 1 つのトランザクションです。次の 4 つは、すべて反映されるか、何も反映されません。

| 表 | 内容 |
|---|---|
| `tasks` | 現在の状態と更新番号。同じ依頼キーは 1 件だけ |
| `events` | 更新ごとの出来事 |
| `objects` | 差分、検証、報告、判断などの原本。同じ名前では上書きできない |
| `page_slots` | ページの公開先ごとの状態。全タスクで共有する。プロジェクト設定の変更を依頼した人も、タスクとは別に、変更ごとに 1 行で残す |

競合は 2 つの仕組みで防ぎます。

- **更新番号の照合。** 読んだときの番号と一致する場合だけ保存します。CLI、画面、進行役のすべてに効きます。
- **進行役の実行権。** 1 つの保存先でタスクを進めるのは 1 プロセスだけです。人の操作に実行権は要りません。

| | SQLite（既定） | PostgreSQL・MySQL |
|---|---|---|
| 使う範囲 | 1 台。複数のプロセスから開ける | 複数台 |
| 実行権 | ロックファイル。プロセスが終われば外れる | DB の時計による期限付き。動いている間は更新する |
| ほかに進行役がいるとき | 2 つ目の `serve` と `work` はエラーで終わる | 待機し、空いたら引き継ぐ。`work -drain` は終わる |
| 実行権を失ったとき | プロセスの終了時だけなので、該当なし | 処理を中断し、進行役としての保存を拒否する |

実行先や AI の応答を待つ間、タスクのトランザクションは開いたままにしません。Sacty v2 の形式だと確認できないデータがある保存先では、内容を変えずに起動を止めます。

## 2 種類の起動方法

どちらも同じ `sacty-control` が動きます。画面と進行役は一緒に起動し、片方が止まればもう片方も止まります。

| | 手元で使う | サービスとして使う |
|---|---|---|
| 起動 | `sacty-v2 serve` | `sacty-control`。[構成例](cloud.md)では `sacty-manager` を並べる |
| 入口 | ループバックだけ | 信頼できる HTTPS の入口の後ろ |
| 認証 | 起動ごとに作るトークン。固定もできる | 固定の共有トークン、または利用者を識別する [OIDC プロキシ](oidc.md) |
| 保存先 | 既定は `~/.sacty-v2` の SQLite | [共有 DB](configuration.md#履歴と成果を保存する) が必須 |
| CLI | 同じ保存先を直接開く | `-server` で HTTP API に接続する |

`sacty-v2 serve` は子プロセスを作らず、同じプロセスのまま `sacty-control` に切り替わります。画面が不要なら `sacty-v2 work` で進行役だけを動かせます。

実行環境の単位は、実行先の `workspace` で別に選びます。

| `workspace` | 環境 | 使える実行先 |
|---|---|---|
| `task` | 続けて動く工程で 1 つを共有する。作業領域と AI のセッションは試行ごとに分ける | Docker、Kubernetes、Manager |
| 省略 | 試行ごとに作って破棄する | Docker、Kubernetes、工程別の HTTP API |

## 構成が保証すること、しないこと

| 仕組み | 保証すること | 保証しないこと | 確かめる方法 |
|---|---|---|---|
| 依存の検査 | 内側の層が外側に依存しない。app 間の依存と循環がない | 規則の正しさ。`domain` での Node.js の入出力の使用も検出しない | 単体試験とレビュー |
| TypeScript の型 | 呼び出し側と実装の形が合う | 実際の DB やコンテナの振る舞い | `make storage-test`、`make container-test` |
| 共通の Manager API | 実装を差し替えられる | 独自の実装が再送や切断に正しく対応すること | [適合試験](manager.md#適合試験) |
| 更新番号の照合と実行権 | 同じ結果を状態に二重に反映しない | 外部 API の呼び出しが 1 回だけであること | 公開先との照合 |
| 原本のダイジェスト | 破損や取り違えに気付ける | DB 全体を書き換えられる人による改ざんの防止 | 保存先の権限とバックアップ |
| 検証と総合判断 | 登録した検証が成功し、同じ版の報告を見て判断した | 仕様どおりであること、見落としがないこと | [独立した検証](configuration.md#守りたい仕様を検証に残す)と人のレビュー |
| コンテナ | 権限を絞り、作業ツリーを直接渡さない | 環境に渡した認証情報やソースを、中の悪意あるコードから守ること | [信頼境界](../SECURITY.md)に沿った運用 |

## 変更するときに見る場所

| 変えたいこと | 場所 |
|---|---|
| 合否、できる操作、入力の規則 | `packages/domain/src` |
| 工程の順序、再試行、結果の採用 | `packages/application/src/engine` |
| 人の操作と公開 | `packages/application/src/decisions` |
| 公開した PR の確認と自動レビューの開始 | `packages/application/src/pulls` |
| DB の対応 | [`contracts/src/store.ts`](../packages/contracts/src/store.ts) と `packages/storage` |
| 実行先の対応 | [`contracts/src/backend.ts`](../packages/contracts/src/backend.ts) と `packages/execution` |
| HTTP API と認証 | `apps/control/src/http` と `apps/control/src/identity` |

変更後は `npm run check` で、整形、lint、依存の向き、型、単体試験をまとめて確かめます。
