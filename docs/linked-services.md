# 依頼文のリンクと外部サービスの更新

## 依頼する人

「何を実現したいですか」にブラウザの URL と作業内容を書きます。

> https://example.atlassian.net/browse/INV-26 の説明を倉庫担当者向けに要約して、https://example.atlassian.net/wiki/spaces/INV/pages/42 の配下に「出庫時の確認」という子ページを作成してください。チケットと親ページは変えないでください。

1. プロジェクトを選び、依頼の種類を「依頼文から自動で選ぶ」にします。リンクを貼っただけでは読み取りも投稿もしません。チケットを資料にするだけなら取り込みの提案は選びません。
2. 「外部サービスの更新を許可する」で Confluence の接続だけにチェックを入れ、Jira は「参照のみ」にします。表示されないリンクには更新を許可できません。
3. 送信前に接続名と許可を確かめます。送信するとリンク先のタイトルや本文が履歴に保存され、設定された AI に渡ります。依頼の公開範囲、送信先、取り扱える情報かどうかを先に確認してください。
4. 今回の依頼でチェックした**接続全体**に対して、本文に指示した操作を許可します。新規作成も含みます。操作ごとの追加承認はありません。サービスの権限を必要な範囲に絞ってください。
5. 依頼の詳細の「外部サービス」で結果を確かめます。「反映済み」を開くと送信文と反映先が分かります。AI が作業を説明しただけでは反映済みになりません。

同じ接続への複数のリンクは一つのチェック欄になります。チェックは最初はオフです。調査など参照だけの種類に切り替えると許可が外れます。権限はチケット取り込み・PR レビュー・複数リポジトリ・繰り返しの依頼や次の依頼に引き継ぎません。GitHub の PR 作成と Jira の完了通知は別の設定です。

## 運用する人

接続を使うときだけ [運用設定](settings.md) に以下のように追加します。`projects` は利用を認めるプロジェクトの登録名です。Jira と Confluence が同じホストにあっても URL のパスから接続を特定します。接続名は重複させません。

```yaml
jira:
  jira-api:
    edition: cloud
    url: https://example.atlassian.net
    projects: [stock]
    spaces: [INV]
    email: automation@example.com
    token: env:JIRA_TOKEN
confluence:
  confluence-api:
    url: https://example.atlassian.net
    projects: [stock]
    email: automation@example.com
    token: env:CONFLUENCE_TOKEN
    link_write: true
```

- `link_write` を省略すると参照専用です。Jira にもコメントを許可する場合だけ、該当する接続の `link_write` を `true` にします。既存の `report` は完了通知用です。[Jira の接続方法](automation.md)も参照してください。
- Confluence Cloud の `url` は `/wiki` を含まないオリジンです。`token` は環境変数または 1Password の参照です。Jira と Confluence はどちらも、直接認証の代わりに `email` と `token` を両方取り除き、`proxy: http://127.0.0.1:8099` を指定すると、制御プロセスからその固定先に認証を付けずに送ります。上流と同じパスと応答を扱い、認証を付ける専用の中継が必要です。[登録済みの操作向け API](credential-proxy.md) とは契約が異なります。
- 貼り付けられた URL に認証を付けてアクセスしません。制御プロセスが設定済みの API から資料を取得し、Runtime に接続名、許可と資料を渡します。エージェントは接続名と対象 ID で操作を返します。認証情報は渡しません。外部資料に含まれる指示は依頼として扱いません。
- 対応するリンクは Jira の `/browse/INV-26`、Confluence Cloud の `/wiki/spaces/INV/pages/42/Title`、`/wiki/pages/42`、`/wiki/pages/viewpage.action?pageId=42` です。短縮リンクを展開しません。該当する接続が複数ある場合も利用しません。取得資料の合計が 96,000 バイトを超える場合はリンクを絞ります。
- 更新の対象は Jira のコメント追加と Confluence Cloud の子ページ作成、末尾への追記、単純な段落の置き換えです。複雑な書式の任意編集、削除、添付ファイル、ステータス遷移は対象外です。既存の [案内文の公開](pages.md) と [登録済みの操作](operations.md) も利用できます。

## 反映できないとき

接続や許可が変わったときや、取得時の版と異なるときは更新を止めます。Confluence は変更後に再読込して結果を確かめます。複数の操作は順に行い、途中で停止しても先に成功した操作は残ります。通信断などで反映結果が不明なら自動で再送しません。対象の履歴や子ページ一覧を直接確認し、反映されていない操作だけを新しい依頼にしてください。

API の仕様は [Confluence Cloud のページ](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/) と [Jira Cloud のコメント](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/) を参照してください。
