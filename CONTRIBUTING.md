# 貢献するとき / Contributing

[日本語](#日本語) · [English](#english)

## 日本語

`main` が開発と正式版の基準です。最新の `origin/main` から作業ブランチを作成し、PR の宛先を `main` にします。次は例です。フォークで作業するときは、上流と自分のリモートを確認して読み替えてください。

```sh
git fetch origin main
git switch -c feat/issue-123-example origin/main
# 変更と試験を作業ブランチにコミットしてから実行
make check web-check
gh pr create --base main
```

- 変更する場所は [アーキテクチャ](docs/architecture.md) で確認できます。v1.31.0 から分岐した独自機能を移す場合は [フォークの移行ガイド](docs/fork-migration-v2.md) を参照してください。
- 編集中は `make check web-check` を使います。PR では `make ci` で型、規約、単体試験、ビルドと配布物の起動を確認します。
- 画面を変更したらローカル Docker で `make ui-test`、レビュー後の修正には `make review-cycle-test`、監査や学習には `make learning-test` を使います。まとめて実行するには `make local-test` を使います。実行結果と未検証の範囲を PR に書いてください。
- 不具合の報告には `sacty --version` の出力を添えます。認証情報、非公開のコード、個人の情報は、Issue、PR、ログ、画面の画像に入れないでください。

## English

Start from the latest `origin/main` and open a pull request against `main`. When working in a fork, check which remote points to the upstream repository before adapting the commands above.

- See the [architecture](docs/architecture.md) and the [guide for forks based on v1.31.0](docs/fork-migration-v2.md), both in Japanese.
- Run `make check web-check` while editing. PRs run `make ci` on the committed tree to check types, conventions, tests and the packaged build.
- For UI changes, run `make ui-test` with local Docker. Use `make review-cycle-test` for corrections after review and `make learning-test` for audit and learning. Run `make local-test` for all three. Include results and any gaps in the PR.
- In an issue, give the output of `sacty --version`. Keep credentials, private code and personal data out of issues, pull requests, logs and screenshots.
