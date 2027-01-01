# 貢献するとき / Contributing

[日本語](#日本語) · [English](#english)

## 日本語

Sacty v2 と v1 は、同じリポジトリの別のブランチで開発しています。直すものに合わせて宛先を選びます。

| 直すもの | 作業を始める場所 | PR の宛先（base） |
|---|---|---|
| Sacty v2（コマンドは `sacty-v2`） | `origin/v2` | `v2` |
| Sacty v1（1.x） | `origin/main` | `main` |

```sh
git fetch origin
git switch -c 作業ブランチ origin/v2
make check web-check
gh pr create --base v2
```

- フォークするときは **Copy the `main` branch only** の選択を外します。付けたままだと `v2` が含まれません。
- **GitHub の画面が最初に選ぶ宛先は `main` です。v2 の PR では `v2` に変えてください。** v1 の利用者は `main` から更新するため、v2 の変更を入れられません。
- `main` に送った v2 の PR は、検査が最初に失敗します。宛先を `v2` に直し、PR を閉じて開き直すと、検査をやり直します。
- v1 と v2 の両方を直すときは、PR を 2 つに分けます。構成が違うため、同じ差分は使えません。
- PR では `make ci` で型、規約、単体試験、ビルド、配布物の起動を確認します。コミット済みの内容が対象です。作業中は `make check web-check` を使えます。
- 画面の操作を変えたら、手元の Docker で `make ui-test` を実行します。レビュー後の修正は `make review-cycle-test`、完了後の監査や学習は `make learning-test` で確認できます。3 つを通すには `make local-test` を使います。結果と未確認の範囲を PR に記載してください。
- Issue には、`sacty-v2 version` の出力か、v1 の版を書きます。
- 認証情報、非公開のコード、個人の情報は、Issue、PR、ログ、画面の画像に入れないでください。

## English

Sacty v2 and v1 live on separate branches of one repository. Choose the branch for what you change.

| Change | Start from | Base of the pull request |
|---|---|---|
| Sacty v2 (the command is `sacty-v2`) | `origin/v2` | `v2` |
| Sacty v1 (1.x) | `origin/main` | `main` |

- When you fork, clear **Copy the `main` branch only**. Otherwise the fork has no `v2`.
- **GitHub preselects `main`. Change the base to `v2` for Sacty v2**, or use `gh pr create --base v2`. Users of v1 update from `main`, so v2 must not get there.
- The first check of a v2 pull request to `main` fails on purpose. Change the base to `v2`, then close and reopen the pull request to run the checks again.
- To fix both versions, open two pull requests. Their code is organized differently.
- Run `make check web-check` while editing. PRs run `make ci` on the committed tree to check types, conventions, tests and the packaged build.
- For UI changes, run `make ui-test` with local Docker. Use `make review-cycle-test` for corrections after review and `make learning-test` for audit and learning. Run `make local-test` for all three. Include results and any gaps in the PR.
- In an issue, give the output of `sacty-v2 version` or your version of v1.
- Keep credentials, private code and personal data out of issues, pull requests, logs and screenshots.
