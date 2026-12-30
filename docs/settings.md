# 運用設定を確認する

プロジェクト、検証コマンド、実行先、認証の参照などの運用設定は、**YAML の設定ファイルだけ**で決まります。変更の履歴を残せるように、運用者が Git で管理してください。画面と API からは変更できません。プロジェクトの名前と Git の URL だけは、[別のファイルに登録](#git-の-url-で登録する)できます。項目の説明は[認証・規約・検証の設定](configuration.md)にあります。

## 起動時の指定

共通の引数はコマンド名の前に、`serve` の引数は後に置きます。両方あれば引数を優先します。

| 引数 | 環境変数 | 内容 |
|---|---|---|
| `-config` | なし | 運用設定のファイル。省略時は作業ディレクトリの `sacty-v2.yaml`、なければ[既定の設定](#運用設定を省いたとき) |
| なし | `SACTY_CONFIG` または `SACTY_PROJECTS_JSON` | [プロジェクトの登録](#git-の-url-で登録する)。省略時は `~/.sacty/config.yaml` |
| `-state` | `SACTY_V2_STATE` | 履歴と成果の保存先。省略時は `~/.sacty-v2` |
| `-driver` と `-dsn-ref` | `SACTY_V2_DB_DRIVER` と `SACTY_V2_DSN_REF` | 設定ファイルの `database` の代わりに使う DB の種類と、接続文字列の参照 |
| `serve -listen` | `SACTY_V2_LISTEN` | 待ち受け先。省略時は `127.0.0.1:4780` |
| `serve -token-ref` | `SACTY_V2_ACCESS_REF` | 固定の接続トークンの参照。省略時は起動ごとに生成 |
| `serve -public-origin` | `SACTY_V2_PUBLIC_ORIGIN` | [信頼済みの HTTPS 入口](cloud.md)のオリジン。共有 DB と固定トークンが必要。[OIDC でログインする構成](oidc.md)では、固定トークンを指定しない |
| `-admin-ref` | `SACTY_V2_ADMIN_REF` | [Git への提案](#管理用の認証を用意する)に使う管理用トークンの参照 |

**保存先は設定ファイルの場所と関係しません。** 設定を移動やコピーしても、同じ `~/.sacty-v2` を使います。別々の設定で動かすときは、`-state` も分けてください。

## Git の URL で登録する

プロジェクトの定義を Git に置く場合は、管理者が名前と URL だけを登録します。`~/.sacty/config.yaml` に次のように書きます。

```yaml
projects:
  sacty: https://github.com/example/project-context.git
```

登録から最初の調査までの手順は、[Git のプロジェクトと規約で始める](git-project.md)にあります。

認証、使ってよい Git（`git_access`）、実行先は、このファイルではなく運用設定に書きます。このファイルに書くと起動しません。逆に、運用設定の `projects` には URL だけの登録を書けません。運用設定は登録したすべてのプロジェクトで共有するので、プロジェクトごとに書く必要はありません。

| 登録の書き方 | 使うとき |
|---|---|
| `~/.sacty/config.yaml` | 通常。Sacty v2 は読むだけで、変更しない |
| `SACTY_CONFIG=ファイル` | 上と同じ形の、別のファイルを使う |
| `SACTY_PROJECTS_JSON='{"名前": "URL"}'` | ファイルを置けない環境で使う |

- 環境変数を指定すると、その登録だけを使います。2 つを同時に指定するとエラーになります。
- 運用設定に `projects` があるときは、環境変数を指定しない限り、登録を読みません。同じ名前が両方にあれば、どちらも使えません。
- URL の誤りや名前の重なりは、その名前だけを使えなくします。ほかのプロジェクトと履歴は使えます。理由は `check` と、`serve` の起動時の表示で確かめられます。
- `~/.sacty/config.yaml` に旧版の設定があれば、変更せずに残し、登録だけを書いた別のファイルを `SACTY_CONFIG` で指定してください。
- 起動と `check` では、登録した Git に接続しません。登録の変更は再起動後に反映します。
- 登録をすべて消して履歴だけを見るときは、`projects: {}` と書きます。環境変数なら `SACTY_PROJECTS_JSON='{}'` です。新しい依頼は作れず、終わっていない依頼は次の実行の前に保留になります。ファイルがないときや、`projects:` の後に何も書いていないときは、書き忘れと区別できないため起動しません。

### 使ってよい Git を決める

運用設定の `git_access` で、登録したプロジェクトが使える Git を決めます。プロジェクトの定義で、この範囲を広げることはできません。

```yaml
version: 1
providers:
  codex:
    auth: { mode: subscription }
git_access:
  repositories:
    - https://github.com/example/project-context.git
    - https://git.example.org/team/    # 末尾が / なら、その下のすべて
```

- **共有 DB を使う構成では、`repositories` に書いた Git だけを使えます。** 省略すると、登録したプロジェクトはどれも使えません。
- 手元の SQLite で使う場合は省略できます。そのときに使える範囲は、下の表のとおりです。ただし、[Manager に作業対象のコードを取得させる](manager.md#使える-github-のリポジトリ)なら省略できません。
- `repositories` を書くと、そこにない Git は使えません。登録した URL と、規約の親やサブモジュールの URL も含めてください。

| 使うもの | `repositories` を省いたとき |
|---|---|
| 登録した Git にある定義、規約、コード | 使える |
| ほかの Git にある規約（親とサブモジュールを含む） | 登録した URL と同じホストにあり、認証なしで読める HTTPS のリポジトリだけ使える |
| ほかの Git にあるコード | 公開されていても使えない。`repositories` に書く |

**`repositories` を項目ごと消しても、制限なしにはなりません。** 一覧で許可していたほかの Git のコードや規約を使う依頼は、次の実行の前に保留になります。その成果を新しい依頼に引き継ぐこともできません。一覧がある間に受け付けた依頼では、公開の規約も同じ扱いです。一覧を戻して再起動し、`retry` を選ぶと、受付時の内容から続きます。

手元のフォルダーにある規約は、`git_access` の `guidance` に登録名と場所を、`directories` に読んでよい範囲を書いたときだけ、登録した Git の規約の代わりに使います。書き方と注意は[手元にある規約を使う](git-project.md#手元にある規約を使う)にあります。`guidance` の名前に合う登録がなければ、起動時と `check` の「案内」で知らせます。

### 運用設定を省いたとき

運用設定のファイルがないか、`projects` のない設定で `backends` を省くと、手元の Docker と、`sh scripts/images.sh build` で作る[標準のイメージ](../docker/images/README.md)を使います。イメージの構築や取得は自動では行いません。`environments` も省いた場合は、次の作業環境を登録します。

| 作業環境 | 使える道具 | プロジェクトの定義で選べる検証 |
|---|---|---|
| `nodejs` | Node.js 26、npm、make、C++ コンパイラ | `node --test`、`npm test` |
| `sacty-base` | Node.js 26、npm | `nodejs` と同じ |
| `nodejs-playwright` | `nodejs` の道具、Playwright 1.61.0、Chromium | `nodejs` の検証、`sacty-playwright npm test` |
| `go` | Go 1.26、C コンパイラ、make、Node.js 26、npm | `go test ./...`、`go vet ./...`、`node --test`、`npm test` |
| `python` | Python 3.13、pip、Node.js 26、npm | `python3 -m unittest`、`node --test`、`npm test` |
| `java` | JDK 21、Maven 3.9、Node.js 26、npm | `mvn --batch-mode --offline test`、`node --test`、`npm test` |

- **検証は、対象の `checks` に選んだものだけを実行します。** 何も選んでいない対象では、これらの環境を使えません。
- 選んだ検証と変更する範囲から必要な道具が分かれば、それがそろう環境のうち、対象の `environments` に先に書いたものを AI を呼ばずに使います。省略時は表の順です。ブラウザや 2 つ目の言語が要るときだけ、`nodejs-playwright`、`go`、`python`、`java` に進みます。Go、Python、Java のうち 2 つ以上が要る対象に合う標準の環境はありません。
- `sacty-base` は `nodejs` より小さい代わりに、コンパイラがありません。ネイティブ拡張を構築するかは調査で分からないため、使うときは対象の `environments` で先に書きます。
- `npm test` の中でブラウザを使う対象では、検証に `sacty-playwright npm test` を選びます。`npm test` のままでは、イメージのブラウザを見つけられません。
- プロジェクトの依存は入っていません。依存が要る対象には[依存を入れたイメージ](../docker/images/README.md#プロジェクトの依存を用意する)を登録します。
- **標準の実行先は、検証中の通信を止めません。** AI と検証が同じコンテナを使うためです。検証コマンドが足りない依存を取得して合格すると、依存の不足に気付けません。[検証中の通信](configuration.md#検証中の通信)で、実行先ごとの違いと対策を確かめてください。
- **`java` に入っている Maven の部品は、標準のプラグインと JUnit 5 の 1 つの版だけです。** ほかの依存、親の POM、版を指定したプラグインを使う対象では、検証が失敗します。先に[依存を入れたイメージ](../docker/images/README.md#java-の検証を用意する)を登録し、`prepare` で確かめてください。Gradle と Maven Wrapper は使えません。

`environments` を 1 件でも書くと、表の環境は登録されません。続けて使うものも一緒に書いてください。版を変えてイメージを構築したときも、実際の版を `tools` に書いて登録し直します。

`providers` がないと担当の AI を決められないため、使えるのは登録の確認とプレビューまでです。手元のログイン情報を自動で探すことはありません。依頼するときは[認証](configuration.md#認証を選ぶ)を指定してください。`projects` を書く設定では、今までどおり `providers` と `backends` が必要です。

### 依頼する前に内容を確かめる

```sh
sacty-v2 projects
sacty-v2 projects sacty
sacty-v2 create -project sacty -target web -preview 確認値 -title '在庫が負になる原因を調べて'
```

`projects` は、AI の認証を設定する前でも使えます。

| コマンド | 分かること |
|---|---|
| `projects` | 選べるプロジェクトと、使えない登録の理由。Git には接続しない |
| `projects 名前` | 今の定義と Git の版、作業対象と指定できる作業環境、規約の取得元、警告、足りない設定、確認値。毎回 Git から読む |
| `projects 名前 -context` | 規約の取得元と版、採用しなかったものとその理由、警告の全件 |

- `create` に `-preview 確認値` を付けると、確認した後に定義か規約が変わっていた場合は受け付けません。断られた依頼は保存されません。`projects 名前` で確かめ直し、新しい確認値で送ってください。
- 使えない作業対象があっても、残りの対象は使えます。ただし、残りが 1 件でも自動では選ばないので、`-target` で指定してください。
- 規約の本文と、禁止の設定の中身は表示しません。すべて読むときは `sacty-v2 -json projects 名前 -context` を使います。

## 内容を確かめる

```sh
sacty-v2 -config sacty-v2.yaml check
sacty-v2 -config sacty-v2.yaml context team
sacty-v2 -config sacty-v2.yaml survey shop
```

- `check` は構文、設定間の参照、規約の合成を検査し、対象・規約・実行先・担当の数を表示します。使えない登録があれば、すべての理由を表示してから、エラーで終了します。認証の値は取得しません。
- `context 名前` は工程ごとの規約と、取得した Git の版を表示します。登録したプロジェクトの規約は [`projects 名前 -context`](#依頼する前に内容を確かめる) で読みます。
- `survey プロジェクト名` は対象ブランチを調べ、言語、テストの候補、使える[作業環境](environments.md)を報告します。コンテナは起動しません。使える作業環境は実行先ごとに違うので、依頼で `-backend` を指定するときは、`survey` にも同じ `-backend` を付けます。調べた実行先は、結果の `backend` に出ます。

画面では、**新しい依頼** で選べるプロジェクト、コンテキスト、実行先、作業環境と変更範囲を確かめられます。「作業環境」に出るのは、その対象に許可された名前です。選んだ実行先で使えるかは、**実行の設定・変更範囲** の **プロジェクトの構成を調べる** で分かります。認証の参照とホストのパスは、この選択肢に出ません。

## 変更して反映する

1. 設定ファイルを直し、差分をレビューします。プロジェクトは `projects` に追加します。秘密の値は書かず、参照名だけを書きます。
2. `check` で検査します。追加したプロジェクトは `survey` でも確かめます。
3. `serve` と `work` を再起動します。イメージやプロジェクトの許可を変えたときは、[Manager](manager.md) も同じ設定で再起動します。許可を外す変更では、[止める順序](#許可を外すとき)を守ってください。
4. 作業環境を使うプロジェクトは、`prepare` で変更前の検証を済ませておけます。

### 許可を外すとき

**許可の取り消しは、古い設定で動く `serve` と `work` がすべて止まるまで効きません。** 次の順に進めます。

1. `publishing` の依頼があれば、先に[公開の結果を照合](guide.md#公開の結果を確認できないとき)します。許可を外した後は照合できません。
2. 同じ保存先や DB を使う `serve` と `work` を**すべて**止めます。1 つずつ入れ替えると、残ったプロセスが古い許可で進めます。
3. Manager を使っていれば、新しい設定で再起動します。
4. `serve` や `work` を起動します。

Manager だけを再起動しても足りません。プロジェクトの許可を外しても、ソースを読み込み済みの環境への送信は止まらないためです。送信済みの処理は、`serve` や `work` を止めても実行先で続きます。起動した後に、許可を外した依頼を保留にして環境を片付けます。

### 変更の効き方

新しい設定は、再起動後に受け付けた依頼から使います。受付済みの依頼が、新しいイメージや検証に切り替わることはありません。**受付時に使っていた許可を外すか変えると、その依頼は次の実行の前に保留になり、承認済みでも公開できません。** 進行中の依頼を終えてから変えてください。

| 変更 | 受付済みの依頼 |
|---|---|
| プロジェクトの追加、`projects.<名前>.checks` の末尾と作業環境の `selectable_checks` への追加、同時実行数の変更 | そのまま進む |
| 使用中の作業環境の `checks`・`checks_on_change` への追加 | 保留 |
| コンテキストの内容の変更 | 受付時の内容のまま進む |
| `git_access.guidance` の追加・変更・削除 | 受付時の内容のまま進む |
| 使用中の手元の規約を含むフォルダーを `git_access.directories` から削除 | 保留 |
| 使用中の対象の `git_access.checkouts` を、別のフォルダーに変更・削除 | 保留 |
| `git_access.checkouts` は変えずに、割り当てたフォルダーの中身を変更・削除 | 受付時の版のまま進む |
| GitHub から読んでいる対象に `git_access.checkouts` を追加 | 受付時の GitHub の版のまま進む |
| `git_access.added_checks` への追加 | そのまま進む。[`recheck` を選んだ依頼](git-project.md#受付済みの依頼に検証を追加する)だけが使う |
| 再検証に使った `git_access.added_checks` の変更・削除 | 使った依頼だけ保留 |
| 取得先、ブランチ、使用中の検証、作業環境、実行先を変更・削除 | 保留 |
| 作業環境がなかったプロジェクトに `environments` を追加 | 保留 |
| 使用中のコンテキストを削除する。使用中のコンテキストや実行先を、プロジェクトの `contexts`・`backends` で選べなくする | 保留 |
| 読み取り範囲や変更範囲を、依頼の範囲より狭くする | 保留 |
| `source: github` のソースを Manager で読み込むプロジェクトの、読み取り範囲を広げる | 読み込み済みの環境では進み、次に読み込むときに停止 |
| `providers` の追加・削除や認証の変更で、担当の接続先が変わる | 保留 |
| [操作の比較](comparison.md)の変更・削除、`overlap_observations` と `collect_failures` の無効化 | 保留 |

保留した依頼は、設定を戻しただけでは再開しません。戻して再起動した後に `retry` を選ぶか、新しい設定で依頼し直します。`publishing` の依頼は `retry` ではなく[照合](guide.md#公開の結果を確認できないとき)します。すでに外部へ渡した認証を止めるには、接続先でも失効させてください。

## 管理用の認証を用意する

画面や遠隔 CLI から [Git の規約](context.md)を変更したり、[知識と決定](learning.md)を提案したりするときだけ必要です。通常の接続トークンに**追加して**使います。それぞれ別の、24 文字以上のランダムな値を用意してください。

```sh
export SACTY_V2_ACCESS_REF=env:FACTORY_ACCESS
export SACTY_V2_ADMIN_REF=env:FACTORY_ADMIN
sacty-v2 -config sacty-v2.yaml serve
```

- 画面の右上の **規約** を開きます。Git の層を持つコンテキストがあれば **Git の規約を編集** が出ます。管理トークンを入力し、**規約を開く** から層とファイルを選びます。差分を確認してから、設定に応じてドラフト PR かコミットを作ります。
- 入力した管理トークンは、その画面を閉じると破棄します。
- 参照を指定しなければ、管理用の API は閉じたままです。管理トークンがあっても、運用設定は変更できません。

## 遠隔 CLI

```sh
export SACTY_V2_SERVER=https://factory.example.org
export SACTY_V2_ACCESS_REF=env:FACTORY_ACCESS
sacty-v2 catalog
sacty-v2 create -project example -title '在庫表示の仕様を調べて'
sacty-v2 list
```

- `catalog` は遠隔専用で、選べるプロジェクトや実行先と、範囲、同時実行数、自動修正の上限を表示します。設定はサービス側のファイルを使い、手元の `-config` は読みません。
- `projects` は手元の CLI と同じ形で表示します。サービスが起動してから誰かが内容を確かめていれば、その時刻と結果も一覧に出ます。
- `survey`、`prepare`、`context`、`show`、`recall` と、`approve` などのタスク操作もできます。操作には対象の版を `-rev` で指定します。`replan`、`decisions`、`logs`、`history`、`diff`、`patch`、`artifact`、ページの反映は、画面かサービス側の CLI を使ってください。
- `context-edit` と `knowledge` には `SACTY_V2_ADMIN_REF` も必要です。HTTPS 入口に別の ID トークンが必要な場合だけ `SACTY_V2_IDENTITY_REF` を指定します。
- 接続先は HTTPS のオリジンかローカルの HTTP に限り、リダイレクトを追いません。`SACTY_V2_SERVER` を設定した端末では `serve` や `check` も遠隔への命令とみなすため、手元で動かすときは外してください。
