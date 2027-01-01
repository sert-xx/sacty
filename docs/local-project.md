# 手元のリポジトリで始める

手元に複製したリポジトリ 1 つを指定して、実際の AI に小さな仕事を頼むまでの手順です。規約や対象の定義を Git に置くなら、[Git の URL で登録する](git-project.md)方法を使います。

先に[通信、権限、費用](../README.md#実際の環境に進む前に)を確かめてください。コマンドは、ソースか、展開した配布物のルートで実行します。

## 1. 準備する

```sh
make build image
cp -n examples/sacty-v2.yaml examples/sacty-v2.local.yaml
```

`make image` は、Claude Code、Codex CLI、GitHub CLI を入れた標準の作業イメージを手元に作ります。すぐ使える配布物に `make` はないので、1 行目を `docker build --target worker -t sacty-v2-worker:dev -f docker/Dockerfile .` に替えます。

コピーした設定ファイルは Git の対象外です。次の項目を直します。相対パスは設定ファイルの場所が起点です。

| 項目 | 指定する内容 |
|---|---|
| `projects.app.path`、`branch` | 対象のリポジトリとブランチ。**コミット済みのファイルだけ**を読む |
| `projects.app.checks` | テストなどの検証コマンド |
| `projects.app.allowed_paths` | 変更を許す範囲。AI に送る範囲も絞るなら [`source_paths`](configuration.md#送信と変更の範囲) を加える |
| `providers` | コードを送ってよい AI の接続先。例は Codex CLI だけ。[認証](configuration.md#認証を選ぶ)は値ではなく参照を書く。両方を書くと、[もう一方にも送ることがある](configuration.md#送る相手を決める) |

検証に依存パッケージが必要なら、ツールと依存を入れた[作業イメージを事前に用意](environments.md#作業イメージを事前に用意する)し、`image` に指定してください。

この設定には `projects` があるため、そのままでは `~/.sacty/config.yaml` の登録を読みません。

## 2. 確かめて起動する

```sh
bin/sacty-v2 -config examples/sacty-v2.local.yaml check
bin/sacty-v2 -config examples/sacty-v2.local.yaml survey app
bin/sacty-v2 -config examples/sacty-v2.local.yaml serve
```

`check` は設定と規約を検査し、`survey` は対象の言語やテストの候補を表示します。どちらも AI を呼ばず、コンテナも起動しません。`serve` は手元だけで開ける画面を起動します。

## 3. 小さく頼む

1. 設定の `github` はコメントのままにします。GitHub の宛先がないので書き込まず、成果はパッチで受け取ります。
2. **種類** の **ほかの種類** から「調査のみ」を選んで依頼します。コードは変更しません。対象のソースは、`providers` に書いた AI の接続先に送られます。
3. 次に「開発 · 提案を先に承認」で小さな変更を頼みます。調査の続きなら、届いた成果の **開発の依頼を用意** を選ぶと、この種類で開きます。提案を直して承認すると、実装、検証、レビューに進みます。
4. 差分と検証結果を見ます。直したい点は **修正を依頼** で伝え、よければ **差分を承認** と **パッチを保存** を選びます。
5. 対象のリポジトリで、保存したパッチを確かめてから適用します。それまで手元のファイルは変わりません。

```sh
git apply --check 保存したファイル.patch
git apply 保存したファイル.patch
```

新しい依頼の既定は「依頼文から自動で選ぶ」です。統括（進め方と指摘の採否を決める AI の担当）が読み取り専用で進め方を選び、開発は提案の承認後に始まります。慣れたら `github` を書き、[GitHub Issue の取り込みとドラフト PR](guide.md#github-issue-とドラフト-pr) も使えます。**書いた後に受け付けた開発は、差分の承認を待たずに[自動でドラフト PR になります](settings.md#pr-を作る先と止め方)。** 止まったときは[停止したとき](guide.md#停止したとき)を参照してください。
