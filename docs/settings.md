# 運用設定を確認する

プロジェクト、検証コマンド、実行先、認証の参照などの運用設定は、**YAML の設定ファイルだけ**で決まります。変更の履歴を残せるように、運用者が Git で管理してください。画面と API からは変更できません。プロジェクトの名前と Git の URL だけは、[別のファイルに登録](#git-の-url-で登録する)できます。項目の説明は[認証・規約・検証の設定](configuration.md)にあります。

## 起動時の指定

共通の引数はコマンド名の前に、`serve` の引数は後に置きます。両方あれば引数を優先します。

| 引数 | 環境変数 | 内容 |
|---|---|---|
| `-config` | なし | 運用設定のファイル。省略時は作業ディレクトリの `sacty-v2.yaml`、なければ[既定の設定](#運用設定を省いたとき) |
| なし | `SACTY_CONFIG` または `SACTY_PROJECTS_JSON` | [プロジェクトの登録](#git-の-url-で登録する)。省略時は `~/.sacty/config.yaml` |
| なし | `SACTY_PRICING_FILE` または `SACTY_PRICING_JSON` | [費用の計算に使う単価](pricing.md)の上書き。省略時は内蔵の単価 |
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
- `~/.sacty/config.yaml` に旧版の設定があれば、変更せずに残し、登録だけを書いた別のファイルを `SACTY_CONFIG` で指定してください。シェルで `export` せず、[v2 の起動用のファイル](coexist-v1.md#v2-を分けて用意する)に書くと、旧版には渡りません。
- 起動と `check` では、登録した Git に接続しません。登録の変更は再起動後に反映します。
- 登録をすべて消して履歴だけを見るときは、`projects: {}` と書きます。環境変数なら `SACTY_PROJECTS_JSON='{}'` です。新しい依頼は作れず、終わっていない依頼は次の実行の前に保留になります。ファイルがないときや、`projects:` の後に何も書いていないときは、書き忘れと区別できないため起動しません。

### 使ってよい Git を決める

運用設定の `git_access` で、登録したプロジェクトが使える Git を決めます。プロジェクトの定義で、使える Git を増やすことはできません。許可した Git の[どこを読むか](git-project.md#読み取る範囲を絞る)は、編集者が定義で決めます。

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

### 設定変更の PR を許可する

登録した Git の `sacty.project.yaml` と `repositories.yaml` を変更する PR は、運用者が `git_access.proposals` に書いた Git だけに作れます。読み取りの許可（`repositories`）とは別に指定します。許可した後の使い方は[プロジェクトの設定を変える](project-edit.md)にあります。

```yaml
git_access:
  repositories:
    - https://github.com/example/project-context.git
  proposals:
    - https://github.com/example/project-context.git   # 登録した Git を 1 件ずつ
```

- 許可は登録名ではなく Git に付きます。同じ Git を別の名前や `git@github.com:` の形で登録していても、1 回書けば足ります。登録名を別の Git に付け替えると、許可は引き継がれません。
- 末尾を `/` にして、まとめて許可することはできません。PR を作れるのは github.com の Git だけです。`ssh.github.com` の URL で登録した Git には作れません。`https://github.com/` か `git@github.com:` の形で登録してください。
- GitHub で改名・移管したら、登録、`repositories`、`proposals`、対象の URL をすべて今の名前に直してください。古い URL に付けた許可は、今の名前の URL には効きません。
- 登録にない URL や PR を作れない URL は、起動時と `check` の「案内」で知らせます。
- この許可があっても、[通常の開発の依頼](git-project.md#コードを対象に加える)では 2 つのファイルを変更できません。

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

`environments` を 1 件でも書くと、表の環境は登録されません。続けて使うものも一緒に書いてください。**`sacty-base` を書かなければ、コードを変えない依頼と作業環境の選択には、標準の `sacty-base:dev` を使い続けます。** 別の名前で構築したときは、`sacty-base` にもその `image` を書きます（[6 種すべての例](coexist-v1.md#作業イメージの名前を分ける)）。版を変えてイメージを構築したときも、実際の版を `tools` に書いて登録し直します。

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
| `projects` | 選べるプロジェクトと、使えない登録の理由、AI の送信先。Git には接続しない |
| `projects 名前` | 今の定義と Git の版、作業対象と指定できる作業環境、規約の取得元、注意、直すまで受け付けない依頼（要対応）、確認値、AI の送信先。毎回 Git から読む |
| `projects 名前 -context` | 規約の取得元と版、採用しなかったものとその理由、規約の注意の全件 |

- 「AI の送信先」は、依頼と対象のコードを受け取り得る接続先です。両方の CLI を登録していれば、最初に使う側と、引き継ぐことがある側の両方が出ます。表示が希望と違えば、依頼せずに運用者へ[送る相手](configuration.md#送る相手を決める)の見直しを頼んでください。
- `create` に `-preview 確認値` を付けると、確認した後に定義か規約、または AI の送信先が変わっていた場合は受け付けません。断られた依頼は保存されません。`projects 名前` で確かめ直し、新しい確認値で送ってください。
- `-preview` を付けない `create` は、送る時点の定義、規約、送信先で受け付けます。確認した範囲だけで依頼したいときは、必ず付けてください。
- 画面では、送信ボタンの上に送信先が出ます。表示した後に変わっていれば受け付けずに知らせ、入力を残したまま今の内容を読み直します。
- **接続方式（`mode`）が同じままの変更は、確認値でも画面でも検出しません。** `base_url`、`region`、認証の参照などを変えても表示と確認値は変わらず、新しい依頼を受け付けて新しい接続先へ送ります。送る相手、地域、契約が替わるときは、運用者が[依頼する人に知らせます](configuration.md#送る相手を決める)。受付済みの依頼は、使った接続先の設定が変わると[保留になります](#変更の効き方)。
- 使えない作業対象があっても、残りの対象は使えます。ただし、残りが 1 件でも自動では選ばないので、`-target` で指定してください。
- 規約の本文と、禁止の設定の中身は表示しません。すべて読むときは `sacty-v2 -json projects 名前 -context` を使います。

## 内容を確かめる

```sh
sacty-v2 -config sacty-v2.yaml check
sacty-v2 -config sacty-v2.yaml context team
sacty-v2 -config sacty-v2.yaml survey shop
```

- `check` は構文、設定間の参照、規約の合成を検査し、対象・規約・実行先・担当の数と AI の送信先を表示します。使えない登録があれば、すべての理由を表示してから、エラーで終了します。認証の値は取得しません。
- `context 名前` は工程ごとの規約と、取得した Git の版を表示します。登録したプロジェクトの規約は [`projects 名前 -context`](#依頼する前に内容を確かめる) で読みます。
- `survey プロジェクト名` は対象ブランチを調べ、言語、テストの候補、使える[作業環境](environments.md)を報告します。コンテナは起動しません。使える作業環境は実行先ごとに違うので、依頼で `-backend` を指定するときは、`survey` にも同じ `-backend` を付けます。調べた実行先は、結果の `backend` に出ます。

画面では、**新しい依頼** で選べるプロジェクト、コンテキスト、実行先、作業環境と変更範囲を確かめられます。「作業環境」に出るのは、その対象に許可された名前です。選んだ実行先で使えるかは、**実行の設定・変更範囲** の **プロジェクトの構成を調べる** で分かります。認証の参照とホストのパスは、この選択肢に出ません。

## 変更して反映する

1. 設定ファイルを直し、差分をレビューします。プロジェクトは `projects` に追加します。秘密の値は書かず、参照名だけを書きます。
2. `check` で検査します。追加したプロジェクトは `survey` でも確かめます。
3. `serve` と `work` を再起動します。イメージ、プロジェクトの許可、`projects` の `source_paths` を変えたときは、[Manager](manager.md) も同じ設定で再起動します。許可を外す変更では、[止める順序](#許可を外すとき)を守ってください。
4. 作業環境を使うプロジェクトは、`prepare` で変更前の検証を済ませておけます。

### 許可を外すとき

**許可の取り消しは、古い設定で動く `serve` と `work` がすべて止まるまで効きません。** 次の順に進めます。

1. `publishing` の依頼があれば、先に[公開の結果を照合](guide.md#公開の結果を確認できないとき)します。許可を外した後は照合できません。
2. 同じ保存先や DB を使う `serve` と `work` を**すべて**止めます。1 つずつ入れ替えると、残ったプロセスが古い許可で進めます。
3. Manager を使っていれば、新しい設定で再起動します。
4. `serve` や `work` を起動します。

Manager だけを再起動しても足りません。プロジェクトの許可を外しても、ソースを読み込み済みの環境への送信は止まらないためです。送信済みの処理は、`serve` や `work` を止めても実行先で続きます。起動した後に、許可を外した依頼を保留にして環境を片付けます。

### 変更の効き方

新しい設定は、再起動後に受け付けた依頼から使います。受付済みの依頼が、新しいイメージや検証に切り替わることはありません。**受付時に使っていた許可を外すか変えると、その依頼は次の実行の前に保留になり、承認済みでも公開できません。** AI の接続だけは例外で、検証済みの差分の承認と公開は続けられます。進行中の依頼を終えてから変えてください。

**取得元の許可を外すと、合格や承認の後でもパッチを取得できません。** 対象は、プロジェクトの登録、運用設定の `projects` に書いた取得先、ブランチ、読み取り範囲と、コードと規約の Git です。差分と履歴は引き続き読めます。元に戻して再起動すれば、承認し直さずに取得できます。作業環境、実行先、AI の接続、登録した Git の定義の変更では、パッチの取得は止まりません。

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
| `git_access.proposals` の追加・削除 | そのまま進む |
| 作業対象の Git を、プロジェクトとして新しく登録 | そのまま進む。ただし、その Git の直下の `sacty.project.yaml` か `repositories.yaml` を変えた差分は、承認も公開もできない。`publishing` の依頼は登録後も照合でき、作成済みの PR があれば記録し、なければ作らない |
| 取得先、ブランチ、使用中の検証、作業環境、実行先を変更・削除 | 保留 |
| 作業環境がなかったプロジェクトに `environments` を追加 | 保留 |
| 使用中のコンテキストを削除する。使用中のコンテキストや実行先を、プロジェクトの `contexts`・`backends` で選べなくする | 保留 |
| 運用設定の `projects` の `source_paths` か `allowed_paths` を、依頼の範囲より狭くする | 保留 |
| 運用設定の `projects` の `source_paths` か `allowed_paths` を広げる、並べ替える、または消す | 受付時の範囲のまま進む。Manager で GitHub のコードを読み込むなら、[止まることがある](#読み取り範囲を変えるとき) |
| 登録した Git の `sacty.project.yaml` か `repositories.yaml` を変更（`source_paths` と `allowed_paths` を含む） | 受付時の内容のまま進む。範囲を狭めても止まらないので、止めるなら依頼を取り消す |
| `providers` に接続先を追加 | そのまま進む。追加した接続先には送らない |
| `providers` から、その依頼でまだ使っていない接続先を削除、または `auth` の内容（方式、参照、`base_url`、`region` など）を変更 | 受付時の接続先がもう 1 つ残っていれば、そのまま進む。外した側には引き継がない |
| `providers` から、その依頼で使った接続先を削除、または `auth` の内容（方式、参照、`base_url`、`region` など）を変更 | 保留。ただし、検証済みの差分の承認とドラフト PR の作成はできる |
| [操作の比較](comparison.md)の変更・削除、`overlap_observations` と `collect_failures` の無効化 | 保留 |

保留した依頼は、設定を戻しただけでは再開しません。戻して再起動した後に `retry` を選ぶか、新しい設定で依頼し直します。`publishing` の依頼は `retry` ではなく[照合](guide.md#公開の結果を確認できないとき)します。すでに外部へ渡した認証を止めるには、接続先でも失効させてください。

### 読み取り範囲を変えるとき

使ってよい Git、読み取り範囲、公開先は、別々に指定します。`source_paths` を広げても、使える Git と公開先は増えません。`git_access.repositories` に加えただけの Git には、Manager から公開できません。

| 決めること | 書く場所 |
|---|---|
| 使ってよい Git | 運用設定の `git_access.repositories` |
| 読み取り範囲 | 対象の `source_paths`。登録したプロジェクトは `repositories.yaml`、ほかは運用設定の `projects` |
| Manager からの公開先 | Manager に渡す運用設定の `projects` のリポジトリとブランチ。Manager の `-publish` も必要 |

**Manager で GitHub のコードを読み込む構成では、Manager も読み取り範囲を照合します。** Manager に渡す運用設定の `projects` に、同じリポジトリがある場合の扱いは次のとおりです。

- **`source_paths` がある**　依頼の範囲と、内容も順序も同じでなければ読み込めません。範囲を広げただけでも、順序を変えただけでも、受付済みの依頼は次に読み込むときに止まります。読み込み済みの環境では進みます。
- **`source_paths` がない**　全体も一部も読み込めるので、項目を消して全体に広げた場合は止まりません。
- **止まった依頼を続ける**　Manager の `source_paths` を受付時の内容と順序に戻し、再起動してから `retry` を選びます。

Manager でも範囲を絞っているなら、`repositories.yaml` の範囲を変えるときに、Manager の `source_paths` も同じ内容と順序にします。先に、進行中の依頼を終えてください。

範囲を絞るために `projects` へリポジトリを書き足すと、`-publish` を付けた Manager では、そのブランチに向けた PR の作成も許可します。同じリポジトリのプロジェクトが複数ある場合は、[Manager の照合の条件](manager.md#使える-github-のリポジトリ)を確かめてください。

## 管理用の認証を用意する

画面や遠隔 CLI から [Git の規約](context.md)を変更したり、[プロジェクトの設定](project-edit.md)を表示・変更したり、[知識と決定](learning.md)を提案したりするときだけ必要です。通常の接続トークンに**追加して**使います。それぞれ別の、24 文字以上のランダムな値を用意してください。

```sh
export SACTY_V2_ACCESS_REF=env:FACTORY_ACCESS
export SACTY_V2_ADMIN_REF=env:FACTORY_ADMIN
sacty-v2 -config sacty-v2.yaml serve
```

- 画面の右上の **プロジェクト** を開きます。Git の層を持つコンテキストがあれば **Git の規約を編集** が出ます。管理トークンを入力し、**規約を開く** から層とファイルを選びます。差分を確認してから、設定に応じてドラフト PR かコミットを作ります。
- Git の URL で登録したプロジェクトの設定は、同じ画面の **プロジェクトの設定** で変えます。管理トークンを入力して **今の設定を開く** を選び、編集するか前の版を選んで、差分と影響を確かめてからドラフト PR を作ります。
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
- `-costs` などを付けない `show ID` の標準出力は JSON です。[取得範囲を絞った](git-project.md#読み取る範囲を絞る)差分を承認できるときは、範囲の外での利用や影響が未確認であることを、端末の標準エラー出力でも知らせます。`-json` を付けたときと、標準エラー出力が端末でないときは出ません。
- `context-edit`、`project-edit`、`knowledge` には `SACTY_V2_ADMIN_REF` も必要です。HTTPS 入口に別の ID トークンが必要な場合だけ `SACTY_V2_IDENTITY_REF` を指定します。
- 接続先は HTTPS のオリジンかローカルの HTTP に限り、リダイレクトを追いません。`SACTY_V2_SERVER` を設定した端末では `serve` や `check` も遠隔への命令とみなすため、手元で動かすときは外してください。
