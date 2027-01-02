# 自動受付・定期実行・Jira

[English](automation.en.md)

## 最初の設定

1. 「新しい依頼」から **自動受付の管理** を開き、プロジェクトを選びます。複数のリポジトリがある場合は、GitHub の監視先を1つ選びます。
2. 開始方法を選んで **プレビュー** します。GitHub と Jira の自動受付では、管理用トークンが必要です。資格情報は運用側に置き、条件や依頼本文には書きません。
3. 日時や抽出結果を確かめます。初回に受け取る既存分はチェックしてください。自動投稿は初期状態でオフです。同じ条件でもう一度登録すると過去分を追加できます。選択後にチケットが変わったら再確認してください。設定を有効にしても、実装の承認は行いません。
4. 「登録済みの設定」で直近の依頼、確認時刻、見送り、失敗の理由を追えます。「履歴と操作」から休止・再開できます。休止しても、進行中の依頼や送信済みの操作は取り消されません。外部受付の再開時は、休止中の更新も対象です。条件を変えるときは旧設定を休止し、新しい条件をプレビューします。

`serve` または `work` の稼働中に巡回します。外部スケジューラーは `poll` を呼び出せます。これは受付と照合だけを1回行うので、作業を進めるには別途ワーカーを動かします。同じ DB で同時に巡回しても、同じ日時や元の Issue、PR、チケットから作る依頼は1件です。

## GitHub

Issue ラベルで変更を提案します。PR ラベルまたはレビュー担当への依頼では、[差分と議論をレビュー](pr-review.md)します。指定する信頼元は、ラベルを付けた人またはレビューを依頼した人のログイン名です。ラベルや担当が現在も一致し、[操作履歴](https://docs.github.com/en/rest/using-the-rest-api/issue-event-types)で付与者が確かめられた依頼だけが対象です。巡回の間に外れたラベルは拾いません。

自動投稿を選んだ PR は採用した指摘を `COMMENT` で返します。手動で始めたレビューは自動投稿に切り替えません。未解消の指摘がある間は作者の返信や push を同じ依頼で確認します。指摘の解消後も、新しいレビュー依頼を検出すると最新版を照合します。CI の変化だけで投稿後の再レビューを繰り返しません。自動受付では修正の push、承認、マージを行いません。

Issue や Jira の本文が更新されても、確定した条件は保持します。詳細で受付時と更新後を比較し、必要なら人が修正を指示します。取り消し済みの Issue は `issue-retry ID -rev N`、Jira は `jira` の `-retry ID` で新しい試行にできます。公開結果が不明な場合は先に照合します。

## 定期実行

新しい依頼で本文、プロジェクト、依頼の種類、必要なリポジトリを選び、「繰り返す」に切り替えます。予定と次の3回をプレビューして有効にします。外部サービスへの更新許可は繰り返しに引き継ぎません。設定済みの予定は「プロジェクト」または依頼フォームの「自動受付の管理」で休止・再開できます。

対象と依頼文を保存し、調査・点検・相談・企画・変更の提案を繰り返します。プレビューには次の3回を指定タイムゾーンで表示します。「今すぐ1回試す」は予定をずらさず、実際の依頼を作ります。前回の依頼が未完了なら見送ります。

- 日次、週次、月次はその地域の時刻に従います。曜日は月曜が1、日曜が7です。月に存在しない日は月末です。
- 夏時間で飛ぶ時刻は次の有効な時刻、重なる時刻は最初の1回です。サーバー停止後は直近1回だけを補い、手動休止した期間は補いません。
- 一時的に作成できなかった予定は同じ枠を再確認してから次へ進みます。人の判断待ちを自動承認しません。

## Jira

対象を選ぶ際に [複数リポジトリ](bundles.md) を指定できます。親が完了してから、通知を有効にした元のチケットに全対象のマージ済み PR リンクをまとめて返します。

運用設定で接続と利用先を定義します。以下は2種類の例です。`report` は投稿を許可する設定です。実際に返す場合は個々の依頼または自動受付でも通知を選びます。

```yaml
jira:
  issues:
    edition: cloud
    url: https://example.atlassian.net
    projects: [shop]
    spaces: [SHOP]
    email: bot@example.org
    token: env:JIRA_TOKEN
    acceptance: customfield_10401
    report: true
  tracker:
    edition: data-center
    url: https://tickets.example.org/jira
    projects: [shop]
    spaces: [SHOP]
    token: op://automation/tracker/token
```

`projects` は Sacty の登録名、`spaces` は任意の Jira プロジェクトキー制限です。`acceptance` は任意の受け入れ条件フィールドです。Cloud はメールと API トークン、Data Center は Bearer トークンを制御側で使います。HTTP はループバックの試験用に限ります。

「新しい依頼」の **依頼の種類** から **チケットから取り込む** を選び、接続名とキーまたは登録先の `/browse/SHOP-42` URL を指定します。複数の変更先があるときは対象を選びます。選択中に本文が変わった場合はもう一度取り込んでください。キー変更後も接続先とチケット ID が同じなら元の依頼を開きます。タイトル・本文・受け入れ条件、親と関連先の概要、コメントを使います。長いときは省略を示します。PR タイトルにはキーを残します。

自動受付ではプロジェクトと任意のラベル、並べ替えを除いた JQL 条件を設定します。信頼する報告者は Cloud では `accountId`、Data Center ではユーザーキーです。登録時に選ばなかった既存チケットは後から編集されても自動で取り込みません。必要なら同じ条件で再度選ぶか、手動指定してください。

完了報告の宛先は元チケットのコメント欄です。閲覧できる人に通知内容が見えるため、公開範囲を確認してから有効にしてください。ステータスは変えません。投稿拒否なら接続を直し `jira-report ID -rev N` で通知だけを再試行します。反映不明なら同じコマンドで照合だけを行います。未反映を人が確かめた場合のみ、送信から10分後に `-missing` を付けると再照合してから再送します。

[Cloud 検索](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/)と[Data Center 検索](https://developer.atlassian.com/server/jira/platform/rest/v10002/api-group-search/)は異なる API を使います。いずれも模擬 API での確認です。導入先で検索、コメントの公開範囲、権限と照合を試験してください。旧 Server の動作確認済みバージョンはありません。

## CLI と API

```sh
sacty-v2 inbox
sacty-v2 -json intake-preview < subscription.json
sacty-v2 subscribe < registration.json
sacty-v2 intake-action RULE_ID -rev N -action pause
sacty-v2 poll
sacty-v2 jira -project shop -site issues -ticket SHOP-42 -target api -report
```

`subscription.json` に以下の1行を選びます。`registration.json` は `{"subscription": …, "preview": "プレビューのdigest", "past": []}` の形です。既存分を指定する場合は `past` に対象の `fingerprint` を入れます。

```jsonl
{"kind":"schedule","project":"shop","target":"api","mode":"research","title":"月次の依存調査","request":"前月の変更を調べる","calendar":{"frequency":"monthly","day":"last","time":"09:00","zone":"Asia/Tokyo"}}
{"kind":"github","project":"shop","target":"api","event":"pr-label","match":"review","actors":["maintainer"],"post":false}
{"kind":"jira","project":"shop","site":"issues","space":"SHOP","label":"ready","query":"status = Open","actors":["reporter-id"]}
```

遠隔の管理操作では `-admin-ref env:SACTY_ADMIN` を共通オプションに追加します。リクエストの型は [automation.ts](../packages/contracts/src/automation.ts) にあります。

| 操作 | HTTP |
|---|---|
| 一覧、巡回 | `GET /api/inbox`、`POST /api/intake/poll` に `{}` |
| 定期予定のプレビュー、登録、操作 | `POST /api/intake/preview`、`/api/schedules`、`/api/intake/action` |
| 外部受付のプレビュー、登録、操作 | `POST /api/admin/intake/preview`、`/api/admin/intake`、`/api/admin/intake/action` |
| チケット、結果通知、未反映確認後の再送 | `POST /api/jira`、`/api/tasks/{id}/jira-report`、`/api/tasks/{id}/jira-resend` |
| Issue の再依頼 | `POST /api/tasks/{id}/issue-retry` |
