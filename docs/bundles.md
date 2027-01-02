# 複数のリポジトリを一緒に変更する

[English](bundles.en.md) · [利用者ガイド](user/README.md)

たとえば API と表示を変更し、別のリポジトリの共通仕様を読みます。依頼は一覧に1件だけ出ます。対象を1件だけ選ぶ場合は、通常の依頼と同じ処理になります。

## 依頼する

1. **新しい依頼** で、Git に登録したプロジェクトを選び、共通の依頼を書いて **リポジトリを追加** を押します。Jira の対象選択でも同じ画面に進めます。
2. API と画面を **変更**、共通仕様を **参照のみ** にします。先に API の候補を検証する必要があるときは、画面の「先に検証する対象」に API を指定します。独立なら指定せず、空き枠に応じて並行させます。
3. **調査と提案を依頼** します。各対象の版と規約が固定され、参照用の調査と変更対象ごとの提案がそろうと、全体の提案が届きます。
4. **契約の変更**、**互換性と途中状態**、**適用手順と切り戻し** を確認します。例として API に任意の項目を追加し、古い画面が使える間に新しい画面へ移行します。片方だけ適用した状態が危険なら、承認前に修正を依頼してください。
5. 必要なら「個別の提案を編集」で各対象の合格条件を直し、PR の適用順を並べます。**全体の提案を承認して着手** で各実装を開始します。先に検証する順番と、人がマージする順番は別々に記録します。

## マージ前に確かめる

変更対象ごとに検証とレビューを行い、PR 方式ならドラフトを作ります。ドラフトが先にできることがあります。**親依頼の必須検証がそろうまでマージを待ってください。** GitHub の保護設定や CI は別途確認します。Sacty が他の人のマージを禁止したり、複数の PR を一括でマージしたりすることはありません。

- **不合格** なら失敗した検証と実際の版を開き、対象の「詳細」で修正を依頼します。同じ PR に追記し、変更を含む組み合わせを再検証します。関係のない検証結果は残ります。
- **未確認** は実行の根拠が足りない状態です。環境や通信を復旧して同じ検証だけを再試行できます。必須なら完了を保留します。任意なら未確認のまま確認範囲に表示します。
- 各 PR を合意した順に確認・マージします。片方だけマージしても親は完了しません。パッチ方式なら各差分を承認します。取り消すと未完の作業が止まります。すでに送った操作、作成済みの PR やマージは取り消されません。

## プロジェクトの登録

[Git 登録](git-project.md)の `repositories.yaml` の例です。`checks` は作業ディレクトリの直下に対象名のフォルダーがある状態で実行します。`spec/verify.mjs` と `spec/mobile.mjs` はこの例のプロジェクトが用意するテストです。

```yaml
repositories:
  api: { repository: https://github.com/example/stock.git, branch: main, environments: [node] }
  web: { repository: https://github.com/example/web.git, branch: main, environments: [node] }
  spec: { repository: https://github.com/example/contracts.git, branch: main }
combinations:
  integration:
    targets: [api, web, spec]
    environment: pair
    checks: [[node, spec/verify.mjs]]
  mobile:
    targets: [web, spec]
    environment: browser
    checks: [[node, spec/mobile.mjs]]
    required: false
```

`required` は既定で有効です。選択した対象だけで実行でき、変更対象をつなぐ必須検証を登録します。複数リポジトリの受付には少なくとも1組が必要です。変更対象が1つで参照先がある場合は、その組を確認する検証を用意します。参照先には基準版を使います。対象と環境は同じ実行先から利用可能にします。Runtime が直接取得する場合は同じ GitHub ホストとタスクごとの作業環境が必要です。

運用設定の `git_access` でプロジェクトコンテキストと各対象を許可し、`environments` に次の定義を追加します。イメージとテストコマンドはプロジェクトで使えるものに置き換えてください。環境の必須コマンドは省略できません。Git の登録だけで任意のコマンドを追加することはできません。

```yaml
environments:
  node:
    image: example/node:1
    checks: [[node, --test]]
  pair:
    image: example/contract-tests:1
    selectable_checks: [[node, spec/verify.mjs]]
  browser:
    image: example/browser-tests:1
    selectable_checks: [[node, spec/mobile.mjs]]
```

## CLI と API

通常は配布物の展開先かビルド済みのソースのルートに `sacty-v2.yaml` を置いて実行します。**[v1 と並行利用する手順](coexist-v1.md)で `./v2` を用意した場合は、その専用フォルダーに移り、以下の `bin/sacty-v2` をすべて `./v2` に置き換えてください。**

依頼の登録や更新だけでは処理は進みません。同じ設定と保存先で `serve` か `work` を起動してください。以下の例では `jq` を使います。

次の内容を `request.json` に保存します。応答が途切れたら同じ利用者、同じ内容、同じキーで再送できます。

```json
{
  "project": "shop",
  "title": "Display remaining stock",
  "request": "Report zero on oversell and show it in the UI. Keep the old client working.",
  "targets": [
    {"target":"api", "role":"change", "environment":"node"},
    {"target":"web", "role":"change", "after":["api"]},
    {"target":"spec", "role":"reference"}
  ]
}
```

```sh
bin/sacty-v2 -json bundle -key stock-042 < request.json > bundle.json
ID=$(jq -er '.id' bundle.json)
bin/sacty-v2 -json show "$ID"
```

`ID` には受付時に返った親の ID が入ります。`show` の `coordination` に対象、検証、適用順が出ます。全体の提案が届いたときに確認用のファイルを用意できます。

```sh
bin/sacty-v2 -json show "$ID" | jq '{revision: .task.revision, brief: .task.brief, order: .coordination.order}' > approval.json
```

`brief.approach` に上の3項目を順に書きます。質問があれば `answer` に回答を加えます。個別の編集は `revisions` に対象名をキーにして提案全体を指定します。内容を確認してから `bin/sacty-v2 bundle-approve "$ID" < approval.json` を実行します。承認後の検証の再試行には `bin/sacty-v2 combination-retry "$ID" -rev N -name integration` を使います。`N` は最新の親の版です。

| 操作 | HTTP |
|---|---|
| 受付 | `POST /api/bundles`、上の JSON と `Idempotency-Key` |
| 進捗 | `GET /api/tasks/{id}` |
| 全体の承認 | `POST /api/tasks/{id}/bundle-approve`、確認済みの承認 JSON |
| 組み合わせの再試行 | `POST /api/tasks/{id}/combination-retry`、`{"revision":12,"name":"integration"}` |

[通常の API の接続方法](architecture.md)を使ってください。版が変わったら読み直し、根拠と条件を再確認します。
