# Sacty の資料 / Documentation

[日本語](#日本語) · [English](#english)

## 日本語

初めて使うときは、[デモ](../README.md#まず試す)から始めてください。

| 読む人 | 資料 |
|---|---|
| 依頼し、成果を確かめて受け取る人 | [利用者ガイド](user/README.md) |
| Sacty が何をして、何を人に任せるかを知りたい人 | [製品仕様](spec/README.md) |
| 導入と運用をする人 | [Git のプロジェクトと規約で始める](git-project.md)、[運用設定](settings.md)、[信頼境界](../SECURITY.md) |
| v1.31.0 の設定を移す人 | [設定のバックアップと移行](migrate-v1.md)、[定義ファイルの案を作る](convert-v1.md)、[並行利用の準備](coexist-v1.md) |
| v1.31.0 から分岐した本体を移す人 | [フォークの差分調査、機能の移植と検証、Codex への指示例](fork-migration-v2.md) |

### 目的から探す

| 目的 | 資料 |
|---|---|
| 操作の細かな規則、CLI、復旧を調べる | [操作と復旧](guide.md) |
| 相談の提案を承認する | [同じ依頼で開発に進む](development.md) |
| 手元のリポジトリを 1 つだけ試す | [手元のリポジトリで始める](local-project.md) |
| 開発以外の仕事を頼む | [調査・企画](guide.md#調査から次の依頼へ) · [調査と試作から開発を頼む](guide.md#調査と試作から開発を頼む) · [Confluence と Notion](pages.md) · [点検と修正](inspections.md) |
| 任せる範囲を決める | [着手前の質問と回答](guide.md#どこまで任せられるか) · [手本になる実装を探す](configuration.md#手本になる実装を探す) |
| 作業環境とイメージを用意する | [作業環境の準備](environments.md) · [言語別の作業イメージ](../docker/images/README.md) |
| AI の送信先、費用、許可を決める | [送る相手](configuration.md#送る相手を決める) · [担当とモデル](configuration.md#担当とモデル) · [使えないときの動作と復旧](guide.md#担当の-ai-を使えないとき) · [費用の単価](pricing.md) · [許可の分け方](../SECURITY.md#許可の分け方) |
| 認証、保存先、検証を設定する | [認証・規約・検証の設定](configuration.md) |
| API と画面の変更をまとめて依頼する | [複数リポジトリと組み合わせ検証](bundles.md) · [English](bundles.en.md) |
| 同じ依頼の担当を変更する | [変更の範囲と中断時の費用](user/README.md#担当を変更する) · [English](user/README.en.md#change-the-agent) |
| 自動受付・予定・Jira | [受付方法と API](automation.md) · [English](automation.en.md) |
| PR レビューと引き継ぎ修正 | [操作・CLI・Enterprise 設定](pr-review.md) · [English](pr-review.en.md) |
| 指摘した後に確かめる | [戻ってきた差分と再承認](guide.md#戻ってきた差分を確かめる) |
| 納品後の不具合を報告し、当時の資料を確認する | [完了監査と次の依頼](audit.md) · [English](audit.en.md) |
| 修正の往復を減らす | [修正の引き継ぎ](corrections.md)（Git の URL で登録したプロジェクトでは既定で有効） · [操作の比較](comparison.md)と[対の操作の規約](paired-operations.md)（既定は無効） |
| 開発の成果を GitHub の PR で受け取る | [PR 方式の使い方](guide.md#pr-方式で受け取る) · [PR を作る先と止め方](settings.md#pr-を作る先と止め方) |
| 作成後の PR をレビューする | [自動レビュー](guide.md#pr-を作った後の自動レビュー) · [観点別レビューの試験版](viewpoint-review.md)（自分で起動したときだけ動く） |
| 過去の判断を調べ、次に生かす | [記録と参考知識](learning.md) |
| チームで使う | [OIDC でのログイン](oidc.md) · [1 台の Linux で、ログインから成果まで](oidc-docker.md) · [プロジェクトの設定を変える](project-edit.md) · [Git のプロジェクト規約](context.md) |
| 実行先をつなぐ | [Agent Manager v2](manager.md) · [OpenAPI](../api/manager-v2.yaml) · [工程別 v1](runtime.md) |
| 登録した外部サービスを更新する | [外部サービスの登録と更新許可](linked-services.md) · [外部作業と復旧](operations.md) · [Credential Proxy の接続試験](credential-proxy.md) · [OpenAPI](../api/credential-proxy-v1.yaml) |
| 統括を複数台で動かす | [DB の切り替え](configuration.md#履歴と成果を保存する) · [Cloud Run サービスと GKE の雛形（クラウド上では未検証）](cloud.md) |
| 仕組みを知る | [設計](architecture.md) |

## English

New to Sacty? Start with the [demo](../README.en.md#try-the-demo).

| If you want to | Read |
|---|---|
| Submit tasks, review results and receive them | [User guide](user/README.en.md) |
| Know what Sacty does and what it leaves to you | [Product specification](spec/README.en.md) |
| Set up a real project | [README](../README.en.md#use-a-real-project) |
| Use the ready-to-use archive | [Getting started](../START.md#english) |

The documents below are in Japanese only.

| Topic | Documents |
|---|---|
| Operation | [Operation, CLI and recovery](guide.md) · [login with OIDC](oidc.md) · [trust boundaries](../SECURITY.md) |
| Setup | [Git projects and rules](git-project.md) · [a repository on your machine](local-project.md) · [operator settings](settings.md) · [credentials, rules and checks](configuration.md) · [environments and images](environments.md) |
| Coming from v1.31.0 | [Migrate a customized fork](fork-migration-v2.md) · [draft the definition files](convert-v1.md) · [run both side by side](coexist-v1.md) |
| After delivery | [Report a defect, review the evidence and draft a follow-up](audit.en.md) |
| Internals | [Design](architecture.md) · [Agent Manager v2](manager.md) · [External actions](operations.en.md) · [Credential Proxy tests](credential-proxy.md) |
