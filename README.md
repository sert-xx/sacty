# Sacty v2

[English](README.en.md)

画面、CLI、GitHub Issue から自然文で依頼できます。調査、企画、案内ページの作成、依存関係や設定の点検、開発に対応します。開発の成果はテストとレビューを経た **Git パッチまたはドラフト PR** です。手元の Docker で始められます。

**2.0.0-rc.1 は公開前の候補です。** ダウンロードできる配布物と、取得できる作業イメージはまだありません。

[まず試す](#まず試す) · [実際の環境に進む前に](#実際の環境に進む前に) · [実プロジェクトで使う](#実プロジェクトで使う) · [チームで使う](#チームで使う) · [v1.31.0 との違い](#v1310-との違い) · [資料](#資料) · [ソースから開発する](#ソースから開発する)

## まず試す

macOS または Linux で、Node.js 24.22 以降、Git、起動済みのローカル Docker を用意します。AI の契約、GitHub の認証、DB は不要です。

**配布物を受け取っている場合**　`SHA256SUMS` と 2 つの `.tar.gz` を同じ場所に置きます。npm もビルドも使いません。中身の確かめ方と消し方は [START.md](START.md) にあります。

```sh
shasum -a 256 -c SHA256SUMS   # shasum がなければ sha256sum -c SHA256SUMS
tar -xzf sacty-v2-2.0.0-rc.1.tar.gz
cd sacty-v2-2.0.0-rc.1
sh demo.sh
```

**ソースがある場合**　npm と Make も用意し、ソースのルートで実行します。

```sh
make demo
```

1. ターミナルに表示された `http://127.0.0.1:4780/#key=…` をそのまま開きます。URL は共有しないでください。
2. **在庫表示のデモを試す** を選び、入力済みの内容のまま **依頼する** を押します。
3. 差分ができたら、**差分を見る** で変更した 1 行を、**検証・判断** でテスト結果と指摘を見送った理由を確認します。
4. **差分を承認** を選び、**パッチを保存** で受け取ります。

Ctrl+C で止め、同じコマンドで再開できます。依頼と成果は残り、開く URL は起動のたびに変わります。ポートが使用中なら `DEMO_PORT=4790 sh demo.sh` か `make demo DEMO_PORT=4790` のように変えます。

### 指摘して直してもらう

元の在庫が負のときの扱いを、途中で決める例です。**新しい依頼** を開き、次のように入力して **依頼する** を押します。

| 欄 | 入力 |
|---|---|
| **種類** | **開発 · 直接実装（条件が必要）** |
| **何を実現したいですか** | 負の在庫を修正で決める |
| **受け入れ条件** | 出庫超過の表示は 0 にする |

1. 質問が出て止まったら、**修正を依頼** に「いいえ。負の在庫は元の計算を残してください。」と書いて送ります。
2. 差分が変わり、テストとレビューをやり直して戻ってきます。**修正の確認** で、指摘と変わったファイルを見比べます。
3. **差分を承認** と **パッチを保存** を選びます。承認した後に修正を頼むと、承認は取り消され、もう一度承認が必要になります。

模擬の AI が読み分ける返事は「はい」と「いいえ」で始まるものだけです。ほかの指摘では差分は変わりません。画面を使わない手順は [CLI でデモを完結する](docs/guide.md#cli-でデモを完結する)にあります。

### 受け取ったパッチを確かめる

パッチは自動では適用されません。別のターミナルでデモを始めた場所に移り、デモ用リポジトリの写しで試します。`xxxxxxxx` は保存したファイルの名前に合わせます。

```sh
git clone -b main .local/demo/stock .local/demo/trial
cd .local/demo/trial
node --test   # 適用前は 1 件失敗する
git apply --check ~/Downloads/sacty-v2-xxxxxxxx.patch
git apply ~/Downloads/sacty-v2-xxxxxxxx.patch
node --test   # 適用後は 3 件とも成功する
```

### デモの範囲

| | 内容 |
|---|---|
| 実際に動く | Docker の起動、差分検査、テスト、履歴の保存、質問、修正、承認 |
| 模擬 | AI の応答だけ。在庫サンプル専用 |
| 使わない | 普段の保存先 `~/.sacty-v2`、手元のプロジェクト、設定済みの `SACTY_*` 環境変数、GitHub の認証 |
| 試さない | 実際の AI の品質、費用、所要時間。GitHub の Issue と PR、非公開の Git、共有 DB、ログイン、Kubernetes、Agent Manager |

リポジトリと履歴は、始めた場所の `.local/demo` に専用のものを作ります。最初からやり直すときは、止めてから `.local/demo` を削除します。

## 実際の環境に進む前に

| すること | 通信する相手 | 必要な権限 | 費用 |
|---|---|---|---|
| デモの準備（初回） | ベースイメージの取得元。ソースからなら npm も | なし | なし |
| デモでの依頼、修正、承認、パッチの保存 | なし。作業コンテナはネットワークなしで動く | なし | なし |
| 標準の作業イメージの構築 | ベースイメージ、OS パッケージ、npm、GitHub の取得元 | なし | なし |
| `projects 名前` での確認 | 登録した Git と規約の Git | 非公開なら読み取り | なし |
| 調査や開発の依頼 | **AI の接続先に、依頼、規約、対象のコードを送る。** 対象を読むために GitHub も使う | AI の契約か API キー、対象の読み取り | **AI の契約に応じてかかる** |
| 差分の承認、パッチの保存 | なし | 画面か CLI に接続できること | なし |
| GitHub のリポジトリを対象にした開発 | 上に加えて、**合格した成果をドラフト PR として GitHub に書き込む。** その後も CI とコメントを読み、AI でレビューする | 対象のリポジトリへの書き込み | PR で動く CI と、PR のレビューと修正に使う AI |

- **コードを送ってよい接続先だけを `providers` に書きます。** Codex CLI と Claude Code の両方を書くと、[もう一方にも送ることがあります](docs/configuration.md#送る相手を決める)。
- 使った AI と換算額は、画面の **履歴** の **担当と費用** に出ます。標準 API の単価での[換算](docs/pricing.md)で、請求額ではありません。
- 最初は小さな調査から始めます。調査、企画、点検は GitHub に書き込みません。**GitHub のリポジトリを対象にした開発では、差分の承認を待たずに[ドラフト PR を自動で作ります](docs/guide.md#pr-方式で受け取る)。** 書き込ませたくなければ、先に[止め方](docs/settings.md#書き込みを止める)を確かめてください。自動マージはしません。
- 信頼できる運用者が管理するリポジトリ向けです。AI の実行先には、対象のソースと一時的な認証情報が渡ります。[信頼境界](SECURITY.md)と[入力の制約](docs/guide.md#対象リポジトリ)を確認してください。

## 実プロジェクトで使う

プロジェクトは名前と Git の URL で登録し、対象と検証はその Git に書きます。すぐに 1 つだけ試すなら、[手元のリポジトリを指定する](docs/local-project.md)こともできます。**v1.31.0 を使っている端末では、先に[並べて試す準備](docs/coexist-v1.md)をしてください。** 登録ファイルとイメージの名前が重なることがあります。

### 1. 作業イメージを作る

展開した配布物か、ソースのルートで実行します。ソースでは先に `make build` を実行してください。

```sh
sh scripts/images.sh build base nodejs
```

`nodejs` は下の例で使う環境です。[ほかの言語](docker/images/README.md)と、[依存を入れたイメージ](docs/environments.md#作業イメージを事前に用意する)も用意できます。

### 2. 登録と設定を書く

URL は自分のものに直します。同じ内容のファイルが [examples/git-project](examples/git-project/sacty-v2.yaml) にあります。

```yaml
# ~/.sacty/config.yaml　登録。書けるのは名前と URL だけ
projects:
  stock: https://github.com/example/project-context.git
```

```yaml
# 登録した Git の直下の sacty.project.yaml　名前と規約の場所
version: 1
name: 在庫管理
context:
  format: sacty-v1
  path: .
```

```yaml
# 同じ場所の repositories.yaml　作業対象、変更してよい範囲、検証
repositories:
  web:
    repository: https://github.com/example/warehouse.git
    branch: main
    environments: [nodejs]
    allowed_paths: [src, test]
    checks: [[node, --test]]
```

```yaml
# コマンドを実行する場所の sacty-v2.yaml　運用設定。AI の接続先と、使ってよい Git
version: 1
providers:
  codex:
    auth: { mode: subscription }
git_access:
  repositories:
    - https://github.com/example/project-context.git
    - https://github.com/example/warehouse.git
```

- 登録した Git に置く 2 つのファイルは、既定ブランチへ push します。
- 例の `subscription` は、Codex CLI の ChatGPT ログインを使います。[ほかの認証](docs/configuration.md#認証を選ぶ)は、値ではなく参照を書きます。
- 対象のコードは `gh auth login` のログインで読みます。開発の成果の PR も同じログインで作るので、対象への書き込み権限も用意します。非公開の規約には、別に[読み取り用の認証](docs/git-project.md#非公開の-git-を読む)が必要です。
- **`git_access` にない Git は使いません。** 登録した Git の側から、許可を広げることはできません。

### 3. 確かめて頼む

```sh
bin/sacty-v2 check
bin/sacty-v2 projects stock
bin/sacty-v2 serve
```

1. `projects stock` に「要対応」があれば直し、「AI の送信先」が送ってよい相手だけかを確かめます。ここまで AI は呼びません。
2. `serve` が表示した URL を開き、種類を「調査のみ」にして依頼します。回答の **この成果から依頼** で、企画や開発に続けられます。
3. 開発は、種類を「開発 · 提案を先に承認」にします。提案を直して承認すると、実装、検証、レビューに進み、合格するとドラフト PR ができます。
4. GitHub で差分と CI を確かめます。直したい点は Sacty v2 の **修正を依頼** か GitHub のコメントで伝え、よければ下書きを解除してマージします。`serve` が動いていれば、マージを自動で見つけて完了にします。

種類の既定は「依頼文から自動で選ぶ」です。URL で登録したプロジェクトでは、この種類で届いた提案を承認できず、開発には[新しい依頼](docs/guide.md#提案を直して承認する)が必要です。

規約の継承、許可、受け付けられないときの直し方は [Git のプロジェクトと規約で始める](docs/git-project.md)に、止まったときの操作は[停止したとき](docs/guide.md#停止したとき)にあります。

### GitHub で差分を承認する

上の例のように対象が GitHub のリポジトリなら、開発の成果はドラフト PR で届きます。登録したリポジトリがそのまま PR を作る先になるので、許可先をもう一度書く必要はありません。

| 開発の対象 | 成果 |
|---|---|
| `repositories.yaml` に書いた github.com のリポジトリ | 自動でドラフト PR |
| `sacty-v2.yaml` の `projects` に `github` を書いたリポジトリ | 自動でドラフト PR |
| GitHub の宛先がないリポジトリ、デモ | パッチ |

- 検証と判断に合格すると、すぐにドラフト PR になります。**人が差分を読む前に、CI がその内容で動くことがあります。** 提案は Sacty v2 で承認しますが、直接実装には提案がありません。
- **PR が下書きの間は、稼働中の `serve` か `work` が CI とコメントを読み、[自動でレビュー](docs/guide.md#pr-を作った後の自動レビュー)します。** 必要と確かめた修正だけを、検証し直して同じ PR に加えます。その分の AI の費用がかかり、CI も動きます。結果と、人が決めることは、画面の **概要** か `show ID` に出ます。
- コメントは、対象に書き込める人が今の版に付けたものだけを、参考情報として使います。必ず直してほしいことは **修正を依頼** に書いてください。
- 承認になるのは、発行した版のマージだけです。レビューの Approve では完了しません。マージは自動で見つけます。すぐに確かめるときや、止めていたときは、**マージ状態を確認** か `reconcile ID -rev N` で照合します。
- PR が開いた下書きで、ほかの人が変更していなければ、**修正を依頼** で同じ PR を更新できます。それ以外では書き込まず、理由を示して止まります。
- **書き込みを止めるとき**　`gh` のアカウントから対象への書き込み権限を外すと、PR を作らず、成果をパッチで受け取れます。対象として使うのをやめるなら、`git_access` から消します。[手順と受付済みの依頼への影響](docs/settings.md#書き込みを止める)を先に確かめてください。
- **以前の設定に `pr_first` があるとき**　この項目は廃止しました。残っていると起動しないので、[移行の手順](docs/settings.md#pr_first-を使っていた場合)に沿って消してください。受付済みの依頼の承認方式は変わりません。

最初の開発を頼む前に、[PR を作る先と注意](docs/settings.md#pr-を作る先と止め方)を読んでください。使い方は [PR 方式で受け取る](docs/guide.md#pr-方式で受け取る)にあります。

## 人が判断するところ

- **実装の前**　提案は目的、条件、方針、対象外、質問を合わせて 800 文字以内です。[提案を訂正](docs/guide.md#提案を直して承認する)し、独立した仕事だけを分担できます。
- **実装の途中**　依存や競合が分かれば[統括が分担を調整](docs/guide.md#残作業の順序と分担を変える)します。統括は、進め方と指摘の採否を決める AI の担当です。条件を訂正したら、先に実装を頼むこともできます。
- **実装の後**　受け入れ条件・委任範囲・既存動作を別々に調べます。統括が検証結果と 3 件の報告を見て、修正・見送り・人への確認を決めます。自動修正の上限は `defaults.max_reworks` で決め、省略時は 1 回、[設定例](examples/sacty-v2.yaml)では 3 回です。
- **人のレビュー**　気になる動作は [修正を依頼](docs/guide.md#差分を見て直してもらう) で伝えます。直し方はお任せで構いません。指摘と返答、変更したファイル、検証の範囲を見て再承認できます。
- **納品の前**　同じ差分への検証と総合判断を照合します。GitHub のリポジトリでは[先にドラフト PR を作り](docs/guide.md#pr-方式で受け取る)、人は GitHub でのマージで差分を承認します。宛先がなければ、人が差分を承認してパッチを受け取ります。自動マージはしません。
- **判断を振り返るとき**　[依頼の原文を検索](docs/learning.md)し、当時の検証、指摘の採否、対応する差分まで確認できます。不採用にした試作の納品を止めたり、[参考知識](docs/learning.md#記録をもとに参考知識を提案する)や[人が決めたこと](docs/learning.md#人が決めたことを別の依頼で使う)を Git に提案したりできます。

AI が条件を見落とすことがあります。重要な仕様は[独立した検証](docs/configuration.md#守りたい仕様を検証に残す)にも加えてください。

## チームで使う

画面と CLI は、依頼を最初に登録した人を作成者として表示します。ほかの人が修正を頼んだり承認したりしても変わりません。

| 使い方 | 作成者の表示 | 必要なもの |
|---|---|---|
| 手元で使う（既定） | ローカル利用者 | なし。ログインも不要 |
| [共有トークン](docs/settings.md#起動時の指定)で接続する | 共有トークン。個人は識別しない | HTTPS の入口、専用 DB |
| [OIDC でログインする](docs/oidc.md)（任意） | ログインした本人 | HTTPS の入口、専用 DB、oauth2-proxy、OIDC の発行元 |

- **ログインは作成者の識別に使います。承認権限は分けません。** 接続できる人は全員、ほかの人の依頼も閲覧、承認できます。[複数人で使うとき](docs/guide.md#複数人で使うとき)を確認してください。
- 専用 DB には、[空の PostgreSQL か MySQL のデータベース](docs/configuration.md#履歴と成果を保存する)を用意します。手元で使う間は、専用の SQLite を自動で作ります。

## v1.31.0 との違い

v1.31.0 とは別のプログラムで、設定と履歴は引き継ぎません。コマンドは `sacty-v2`、保存先の既定は設定ファイルの場所によらず `~/.sacty-v2` です。**v1.31.0 の設定、保存先、DB はそのまま残し、v2 には指定しないでください。** v2 が作成したと確認できない DB を指定した場合は、内容を変えずに停止します。[並べて試し、切り替え、戻す手順](docs/coexist-v1.md)に、[まだ移せないもの](docs/coexist-v1.md#まだ移せないもの)もまとめています。

| 項目 | Sacty v2 の動作 |
|---|---|
| 常駐 | v1.31.0 の daemon は使わない。`serve` か `work` を起動している間だけ進む |
| 設定 | YAML ファイルだけを使い、Git で管理する。画面では[運用設定を変更できない](docs/settings.md) |
| 規約 | コンテキストリポジトリは [URL の登録](docs/git-project.md)で読める。[動作が変わる点](docs/git-project.md#v1310-の規約との違い)がある |
| AI への接続 | v1.31.0 の Gateway は使わない。[登録した認証](docs/configuration.md#認証を選ぶ)で Claude Code か Codex CLI を動かす。担当とモデルは接続先から決まる |
| 実行先 | 既定は Docker。Kubernetes と独自のコンテナ API も選べる |
| コンテナ | **構築済みのイメージだけを使う。** 依頼の実行中にイメージをビルドせず、Compose も起動しない |
| 納品 | パッチかドラフト PR まで |

## 資料

| 目的 | 読むもの |
|---|---|
| 手元で使う | [Git の URL で登録して始める](docs/git-project.md) · [手元のリポジトリで始める](docs/local-project.md) · [操作・復旧](docs/guide.md) · [認証・規約・検証の設定](docs/configuration.md) · [作業環境の準備](docs/environments.md) · [言語別の作業イメージ](docker/images/README.md) |
| v1.31.0 から移る | [並べて試し、切り替え、戻す](docs/coexist-v1.md) · [定義ファイルの案を作る](docs/convert-v1.md) |
| 開発以外の仕事を頼む | [調査・企画](docs/guide.md#調査から次の依頼へ) · [調査と試作から開発を頼む](docs/guide.md#調査と試作から開発を頼む) · [Confluence と Notion](docs/pages.md) · [点検と修正](docs/inspections.md) |
| 任せる範囲を決める | [着手前の質問と回答](docs/guide.md#どこまで任せられるか) · [手本になる実装を探す](docs/configuration.md#手本になる実装を探す) |
| AI の送信先、費用、許可を決める | [送る相手](docs/configuration.md#送る相手を決める) · [担当とモデル](docs/configuration.md#担当とモデル) · [使えないときの動作と復旧](docs/guide.md#担当の-ai-を使えないとき) · [費用の単価](docs/pricing.md) · [許可の分け方](SECURITY.md#許可の分け方) |
| 指摘した後に確かめる | [戻ってきた差分と再承認](docs/guide.md#戻ってきた差分を確かめる) |
| 修正の往復を減らす | [修正の引き継ぎ](docs/corrections.md)（Git の URL で登録したプロジェクトでは既定で有効） · [操作の比較](docs/comparison.md)と[対の操作の規約](docs/paired-operations.md)（既定は無効） |
| 開発の成果を GitHub の PR で受け取る | [PR 方式の使い方](docs/guide.md#pr-方式で受け取る) · [PR を作る先と止め方](docs/settings.md#pr-を作る先と止め方) |
| 作成後の PR をレビューする | [自動レビュー](docs/guide.md#pr-を作った後の自動レビュー) · [観点別レビューの試験版](docs/viewpoint-review.md)（自分で起動したときだけ動く） |
| チームで使う | [信頼境界](SECURITY.md) · [OIDC でのログイン](docs/oidc.md) · [1 台の Linux で、ログインから成果まで](docs/oidc-docker.md) · [運用設定の確認と変更](docs/settings.md) · [プロジェクトの設定を変える](docs/project-edit.md) · [Git のプロジェクト規約](docs/context.md) |
| 実行先をつなぐ | [Agent Manager v2](docs/manager.md) · [OpenAPI](api/manager-v2.yaml) · [工程別 v1](docs/runtime.md) |
| 統括を複数台で動かす | [DB の切り替え](docs/configuration.md#履歴と成果を保存する) · [Cloud Run サービスと GKE の雛形（クラウド上では未検証）](docs/cloud.md) |
| 仕組みを知る | [設計](docs/architecture.md) |

ヘッダーの `X-Kouba-*`、Host の `kouba.local`、作業イメージの `/usr/local/bin/kouba-worker`、検証出力の `KOUBA_EXAMPLES_V1` は公開済みの契約の識別子です。製品名に合わせて書き換えないでください。

## ソースから開発する

TypeScript と Node.js の npm ワークスペースです。製品のビルドと実行に Go は使いません。

| 場所 | 内容 |
|---|---|
| `apps/` | `web`（画面）、`cli`、`control`（API と進行）、`manager`（コンテナの起動と回収）、`runtime`（作業コンテナ内の実行） |
| `packages/` | 共有する型、判断の規則、ユースケース、設定、保存、実行先、外部連携 |

```sh
make build
make check
```

`make build` は依存を入れ、`bin/` に 4 つのプログラムを、`apps/web/out/` に画面を作ります。起動時は両方を使うため、配置を変えないでください。`make check` は書式、lint、依存の向き、型、テスト、ビルドを確かめます。どちらも Docker は不要です。

利用条件は [LICENSE](LICENSE) と [LICENSE.Kouba](LICENSE.Kouba)（どちらも MIT License）にあります。すぐ使える配布物に含まれる第三者の部品は、同梱の `THIRD_PARTY_NOTICES.txt` に示します。Claude Code、Codex CLI、GitHub CLI は作業イメージのビルド時に取得します。Java のイメージでは、Maven のプラグインと JUnit 5 も取得します。
