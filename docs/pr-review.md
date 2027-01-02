# 他の人が作成した PR をレビューする

[English](pr-review.en.md)

## 最初のレビュー

「新しい依頼」の「依頼の種類」で「PR レビュー」を選び、プロジェクト、必要ならリポジトリを選び、PR の URL を入力します。「GitHub 接続を診断」で対象の読み取り、Issue 利用、push 権限の報告を確かめられます。診断で実際の書き込みはしません。ブランチ保護、コメント権限、追記 API の利用可否は個別の操作時に確定します。

同じ PR をもう一度指定すると以前の依頼を開きます。Sacty が作った PR なら[作成した依頼](guide.md#pr-を作った後の自動レビュー)で続きを扱います。手動の初回レビューでは PR に書き込みません。fork は差分の確認までで、作者のコードを取得して実行しません。

1. 結果の上部で比較元と先端、CI、影響と根拠、人が確かめる箇所を確認します。目的・範囲・既存動作と、必要に応じた専門観点をまとめて判断します。観測に失敗したときは未確定です。見送ったものは理由とともに履歴に残ります。
2. 伝える指摘を選び、残す指摘があれば見送り理由を記入します。「GitHub に投稿」で要約と選択した行コメントを一つのレビューとして送信します。承認や変更要求は送りません。投稿先が変わった場合は再レビューします。投稿後の更新なら旧版への投稿と表示します。
3. 作者の返信や push 後に「更新を確認して再レビュー」を選びます。以前の指摘を修正済み、未解消、撤回、保留などに分けます。以前投稿した行を繰り返し投稿しません。返信だけで修正済みにはなりません。作者が一部だけ修正した場合、同じ指摘に今回の行を結び付けて、残った問題だけを引き継げます。結び付きを確認できない場合は保留します。

自作 PR でも、他者 PR でも、低・中・高・評価不能と根拠、影響、未確認、確認箇所を示します。指摘がなくてもデータ削除などは高リスクです。評価だけでは再実装も承認も始まりません。

## 更新後に以前のイメージが見つからない場合

同じタグを付け替えても、再試行は固定済みのイメージを使います。まず以前の ID のイメージを復元してください。復元できない場合は、管理者が**同じ実行先のイメージ参照だけ**を別のタグ（ローカル Docker）または新しいダイジェストに変更し、設定を反映します。保留中の他者 PR で「更新を確認して再レビュー」または `review-refresh ID -rev N` を使います。

新しいイメージを確認できると、新しい回の冒頭から見直します。以前の投稿は残り、途中の観測は引き継ぎません。完了したレビューで差分や議論に更新がないときは、新しい回を開始しません。実行中の依頼や作業環境が残っている場合、先に処理の終了を確認してください。

## 修正を引き継ぐ

未解消の指摘を選び、「選択した指摘の修正を依頼」を押します。指摘の投稿は必須ではありません。別の修正依頼で作者の先端から変更を作り、設定した検証とレビューを行います。**追記する差分と宛先を確認して、同じ PR への追記を許可したときだけ**、作業ブランチにコミットを追加します。別の PR は作りません。

- 追記前に作者が先端を変えたら、その版を上書きしません。修正案はパッチとして確認し、元のレビューを更新して変更を照合してください。書き込み権限がない場合も、実装できる同一リポジトリならパッチを受け取れます。
- 追記後は元のレビューで選んだ指摘の解消を照合します。未確認や見落としがあれば結果を開き、人が次の対応を決めます。修正を繰り返したり、マージしたりはしません。
- 投稿や追記の応答を失ったら「照合」を使います。照合で再送はしません。10分以上経過し、全件の投稿照合または元の先端の確認で未反映を確かめた場合のみ、再度の選択・確認ができます。照合自体が失敗したら接続や閲覧権限を確認します。

## GitHub Enterprise Server

運用設定でホストを明示します。次の例は Git 登録の対象を許可する部分です。個別のプロジェクトで使える対象は引き続き `repositories.yaml` で指定します。ホストを省いた `owner/repo` は GitHub.com のままです。

```yaml
git_access:
  github_hosts: [code.example.org]
  repositories:
    - https://code.example.org/team/context.git
    - https://code.example.org/team/shop.git
```

- 運用プロセスで `gh auth login --hostname code.example.org` を実行し、対象ホストのログインを用意します。Git の設定取得用資格は[別に設定](git-project.md#非公開の-git-を読む)します。クラウドの実行環境には同じホストの専用資格を与えます。GitHub.com のトークンで代用しません。
- 独自の CA が必要なときは、制御、Manager、Runtime が使う信頼ストアに追加してください。ホスト専用の公開 CA バンドルを使う場合は各環境の `/etc/sacty/github/code.example.org.crt` に配置します。接続先の検証をオフにしないでください。
- 別ホストの同名のリポジトリは別の対象です。REST、GraphQL、Git、レビュー、Issue、CI、PR の宛先を同じホストに固定します。追記には先端を条件にする GraphQL の操作が必要です。対応していない環境ではパッチを使ってください。

| 対象 | 確認状況 |
|---|---|
| GitHub.com | 非公開の試験用 PR で、行レビュー、返信、修正の追記、解消確認と人が行うマージを確認 |
| GitHub Enterprise Server | 模擬 API で検査。実機確認済みの版はまだありません。導入前に対象版の独自 CA、権限、CI と追記 API を確認してください |

## CLI と制御 API

```sh
bin/sacty-v2 github-check -project shop -target api
bin/sacty-v2 review-pr -project shop -target api -url https://code.example.org/team/shop/pull/42
bin/sacty-v2 -json show "$id"
bin/sacty-v2 review-post "$id" -rev "$rev" -select "$finding" -omit "別件として調査"
bin/sacty-v2 review-reconcile "$id" -rev "$rev"
bin/sacty-v2 review-refresh "$id" -rev "$rev"
bin/sacty-v2 review-repair "$id" -rev "$rev" -select "$finding"
bin/sacty-v2 repair-append "$repair" -rev "$revision" -digest "$digest"
```

各操作の前に現在の依頼の版を確認します。上の例は独立した操作です。修正依頼だけは別の ID と版、確認した差分の digest を使います。指摘はカンマ区切りで、要約だけなら `-select none` を指定します。投稿の照合を打ち切る `review-stop` は `review-reconcile` と、追記をやめる `repair-patch` は `repair-append` と同じ引数です。既存の実行プロセスが必要です。

| 操作 | リクエスト |
|---|---|
| GET `/api/projects/{project}/github?target=api` | 診断。登録先に対象が一つなら target を省略可 |
| POST `/api/reviews` | project、url、必要に応じ target、backend、preview |
| POST `/api/tasks/{id}/review-refresh` または `review-reconcile` | revision |
| POST `/api/tasks/{id}/review-post` または `review-repair` | revision、selected（指摘 ID の配列）。投稿のみ omitted（見送り理由） |
| POST `/api/tasks/{id}/review-stop` | revision。編集・削除等で投稿を照合できないときは、10分後から結果不明のまま再送を打ち切る |
| POST `/api/tasks/{repair}/repair-patch` | revision、digest。追記を止めてパッチ受取へ切り替える。確認直後で結果が不明なら4分待つ。以前の書き込みは取り消さない |
| POST `/api/tasks/{repair}/repair-append` | revision、digest。確認済みなら反映照合のみ |

変更操作は更新後の依頼を返します。表示には `GET /api/tasks/{id}` の `task.external_review.rounds`、`review_comments`、`task.repair_pull`、`current_risk` を使います。作成者と操作した本人は認証した入口で判定します。
