# v1.31.0 と並べて試し、切り替え、戻す

v1.31.0 を残したまま Sacty v2 を試し、リポジトリ 1 件ずつ切り替え、必要なら戻す手順です。定義ファイルは[エクスポートから案を作れます](convert-v1.md)。

- **1 つのリポジトリを動かすのは、どちらか一方だけにします。** v2 が同じ Issue の重複を見分けるのは、同じ保存先の中だけです。v1.31.0 のタスクは分かりません。
- **v1.31.0 の設定ファイル、保存先、DB を v2 に指定せず、プロジェクトも削除しません。** v1.31.0 の画面で変えるのは、切り替える対象の登録と定期処理だけです。
- **結果の分からない公開が残る間は、もう一方で同じ仕事を始めません。**

この手順では v1 の登録ファイルを残します。同じ端末で v2 に切り替える場合は、併用を終えてから [登録を一括移行する手順](migrate-v1.md) を使えます。併用中は `migrate-v1 --apply` を実行しません。

## 始める前に確かめる

| 確かめること | 方法 | 進まない条件 |
|---|---|---|
| 移せる仕事か | [まだ移せないもの](#まだ移せないもの) | 必要な機能が一つでも当てはまる |
| 規約と対象 | v1.31.0 の画面でエクスポートし、[`convert-v1`](convert-v1.md) に渡す。ファイルは戻すときの控えにする | 「先に決める」が残る |
| 作業イメージの名前 | `docker image ls --filter reference='sacty-*'` | これから作る `sacty-base:dev` などを、v1.31.0 が使っている。[名前を分けて登録](#作業イメージの名前を分ける)するまで、構築も依頼もしない |

## v2 を分けて用意する

ソースから起動コマンドを入れる場合は、v1 の `sacty` を残すため、`SACTY_BIN_DIR="$HOME/.local/sacty2/bin" npm run cli:install` とします。以下の起動用ファイルでは `/opt/sacty-v2/bin/sacty-v2` の代わりに `"$HOME/.local/sacty2/bin/sacty"` を使えます。通常の `npm run cli:install` は同じ場所にある v1 のランチャーを置き換えます。

専用のフォルダー（例は `~/sacty-v2-trial`）に、次の 3 つを置きます。`SACTY_CONFIG` は `export` せず、起動用のファイルに書きます。シェルで `export` すると、そこから起動する v1.31.0 にも渡るためです。

```yaml
# projects.yaml：登録する名前と Git の URL だけを書く
projects:
  stock: https://github.com/example/project-context.git
```

```yaml
# sacty-v2.yaml：認証と、使ってよい Git
version: 1
providers:
  codex:
    auth: { mode: subscription }
git_access:
  repositories:
    - https://github.com/example/project-context.git
```

```sh
#!/bin/sh
# v2：いつも同じ登録と設定で起動する
here=$(cd "$(dirname "$0")" && pwd)
unset SACTY_PROJECTS_JSON SACTY_V2_SERVER SACTY_V2_STATE SACTY_V2_DB_DRIVER SACTY_V2_DSN_REF
export SACTY_CONFIG="$here/projects.yaml"
exec /opt/sacty-v2/bin/sacty-v2 -config "$here/sacty-v2.yaml" "$@"
```

`/opt/sacty-v2` は、v2 を置いた場所に直します。すぐ使える配布物なら展開した場所、ソースなら `make build` を済ませたルートです。

```sh
cd ~/sacty-v2-trial && chmod +x v2
./v2 check            # 設定を調べる。登録した Git、AI、履歴の DB は開かない
./v2 projects stock   # Git の規約と作業対象を読む。ここで ~/.sacty-v2 ができる
```

**`check` のエラー、`projects` の「要対応」、想定と違う「AI の送信先」があれば、依頼せずに直します。** 最初の依頼は、[最初の調査を頼む](git-project.md#最初の調査を頼む)の手順 1 で作業イメージを作ってから、手順 5 のとおりに行います。`bin/sacty-v2` は `./v2` に読み替えます。イメージの名前が v1.31.0 と重なるなら、手順 1 の代わりに[名前を分けて](#作業イメージの名前を分ける)作ります。

- 履歴は `~/.sacty-v2` に保存します。共有 DB を使うなら、[空の専用 DB](configuration.md#履歴と成果を保存する) を設定ファイルに書きます。保存先を変えるなら、`v2` の最後の行の `-config` の前に `-state` を加え、まだないパスか、権限 0700 の空のフォルダーを指定します。まだないパスなら、v2 が 0700 で作ります。`mkdir` だけで作ったフォルダーは、空でも権限が合わずに断ることがあります。v1.31.0 の設定だけが入ったフォルダーも、変更せずに断ります。
- 画面は `./v2 up --port 4790` で開きます。`up` の既定は v1.31.0 と同じ `4700` です。画面と API で同じポートを使うため、`--daemon-port` は外します。`./v2 serve`（既定は `4780`）も引き続き使えます。以下では、`serve` の停止・再起動の手順は `up` にも当てはまります。
- 切り替えるまで、作業対象のコードの Git は `git_access.repositories` に書きません。この間、`projects` にその対象が許可されていないと出るのは想定どおりです。コードを使わない調査だけなら、v1.31.0 を動かしたまま試せます。

### 作業イメージの名前を分ける

`sacty-base:dev` などの名前が v1.31.0 と重なる端末だけで行います。同じ名前で構築すると、名前が v2 のイメージに付け替わり、v1.31.0 が使うイメージも変わります。

1. v2 を置いた場所で、名前を分けて構築し、検査します。**`IMAGE_TAG` は毎回付けます。** 付け忘れると、`sacty-base:dev` を親にしたり、名前を付け替えたりします。[依存を入れたイメージ](environments.md#作業イメージを事前に用意する)を作るときも、親に分けた名前を指定します。

```sh
IMAGE_TAG=v2 sh scripts/images.sh build
IMAGE_TAG=v2 sh scripts/images.sh check
```

2. `sacty-v2.yaml` の末尾に、次の登録を加えます。標準の登録と違うのは `image` だけです。使わない作業環境は消せますが、**`sacty-base` は消しません。** 作業環境の名前は同じなので、Git にあるプロジェクトの定義は直しません。

```yaml
environments:
  nodejs:
    description: Node.js と npm。ネイティブ拡張も構築できる
    image: sacty-nodejs:v2
    tools: { node: "26.15.1", make: "" }
    selectable_checks: [[node, --test], [npm, test]]
  sacty-base: # 調査や相談、作業環境の選択に使う
    description: Node.js と npm だけ。コンパイラはない
    image: sacty-base:v2
    tools: { node: "26.15.1" }
    selectable_checks: [[node, --test], [npm, test]]
  nodejs-playwright:
    description: Node.js と、ブラウザを操作する Playwright と Chromium
    image: sacty-nodejs-playwright:v2
    tools: { node: "26.15.1", make: "", playwright: "1.66.1" }
    selectable_checks: [[node, --test], [npm, test], [sacty-playwright, npm, test]]
  go:
    description: Go と C のコンパイラ。Node.js と npm も使える
    image: sacty-go:v2
    tools: { go: "1.26", make: "", node: "26.15.1" }
    selectable_checks: [[go, test, ./...], [go, vet, ./...], [node, --test], [npm, test]]
  python:
    description: Python と pip。Node.js と npm も使える
    image: sacty-python:v2
    tools: { python: "3.13", node: "26.15.1" }
    selectable_checks: [[python3, -m, unittest], [node, --test], [npm, test]]
  java:
    description: JDK と Maven。依存は標準のプラグインと JUnit 5 だけ。Node.js と npm も使える
    image: sacty-java:v2
    tools: { java: "21", maven: "3.9", node: "26.15.1" }
    selectable_checks: [[mvn, --batch-mode, --offline, test], [node, --test], [npm, test]]
```

3. `./v2 check` と `./v2 projects stock` で確かめ、`serve` と `work` を起動していれば再起動します。

| 使う場面 | 使うイメージ | 登録が足りないとき |
|---|---|---|
| コードを変えない依頼（相談、調査）と、作業環境の選択 | `sacty-base` の `image`。プロジェクトの定義に `base_environment` があれば、その作業環境 | `sacty-base:dev` のまま。**その名前の v1.31.0 のイメージがあれば、それを使って始めます。** `check` の「案内」に「environments に sacty-base がない」と出ます |
| 実装と検証 | 対象に選んだ作業環境の `image` | その作業環境は使えません。標準の名前のイメージには替えません |

最初の依頼が終わったら、`./v2 show ID` の「固定した実体」が、分けた名前のイメージ ID と同じことを確かめます。調査なら `sacty-base:v2`、開発なら選ばれた作業環境のイメージと比べます。

```sh
docker image inspect --format '{{.Id}}' sacty-base:v2
```

「ローカルの Docker に指定イメージがありません」で止まったときは、表示された作業環境の `image` を見ます。

- **名前が正しい**　その名前で構築し、`./v2 retry ID` で続けます。
- **名前が違う**　`sacty-v2.yaml` を直して再起動し、新しく依頼します。受付済みの依頼は、直した名前に切り替わりません。別のイメージに変えると、前のイメージで受け付けた依頼は[保留になります](settings.md#変更の効き方)。

## 対象を切り替える

1 から 5 は v1.31.0 の側の操作です。

1. 対象のタスクを、すべて完了か中止にします。「PR の対応待ち」も終わっていないタスクです。後続のタスクを作る設定なら、完了した後に増えていないかも見ます。
2. v1.31.0 が作った PR を、マージするか閉じます。
3. 対象のスケジュールタスクを止めます。
4. プロジェクトの設定の「対象」から、そのリポジトリを外します。Org で登録していれば、v1.31.0 に残すリポジトリを 1 件ずつ加えてから Org を外します。チケットを取り込んでいれば、取り込み先も見直します。取り込みのラベルとレビューの依頼の設定は全プロジェクトに共通なので、1 件の切り替えでは変えません。
5. 取り込みの間隔（既定は 5 分。種類ごとに違えば最も長いもの）より長く待ちます。その後に、対象の新しいタスクが増えていないことと、**終わっていないタスクが 0 件であること**を確かめます。取り込みと定期処理は 4 まで動いているので、1 の後に増えたタスクが残ることがあります。残っていれば 1 と 2 をやり直し、もう一度待って確かめます。
6. `sacty-v2.yaml` の `git_access.repositories` に対象の URL を加え、`serve` と `work` を再起動します。`./v2 projects stock` で確かめてから依頼します。この後の開発の依頼は、合格すると[自動でドラフト PR になります](settings.md#pr-を作る先と止め方)。

**1 から 5 のどれかを確かめられなければ、6 に進まず、対象を v1.31.0 に戻して保留にします。** v1 の受付条件や定期予定は移りません。切り替えた後、必要なものだけ [v2 でプレビューして登録](automation.md)します。既存分の取り込み対象に v1 で処理済みの依頼を含めないでください。

## まだ移せないもの

次の機能が必要な対象は、v1.31.0 の「対象」に残し、v2 の `git_access.repositories` に書きません。これが保留の状態です。必要がなくなったら、[切り替え](#対象を切り替える)から始めます。

| v1.31.0 で使っているもの | v2 での扱い | 保留にする場合 |
|---|---|---|
| Org 全体の登録 | リポジトリを 1 件ずつ書く | 増えたリポジトリも自動で対象にしたい |
| Issue、PR、チケットの自動の取り込みとスケジュールタスク | [GitHub・Jira の受付条件と定期予定](automation.md)を新たに登録する | 旧設定の自動移行や Jira の実機確認済みバージョンが必要 |
| Gateway、MCP、外部 PF の API | 使わない。[人が調べて答える](git-project.md#以前の連携が必要なとき) | 毎回、自動の照会が必要 |
| 共用の Compose、実行に合わせたイメージの構築 | 使わない。依存を入れたイメージを[先に用意する](environments.md#作業イメージを事前に用意する) | テストに Compose のサービスが必要 |
| GitHub Enterprise Server の PR | [ホスト別に設定](pr-review.md#github-enterprise-server)し、対象版で実機確認する | 実機で確認済みのバージョンが必要 |
| Slack の通知、マージ後の監視 | ない | 通知か監視を前提に運用している |

## v2 を止めて v1.31.0 に戻す

1. 新しい依頼をやめるよう知らせ、同じ保存先を使う `up`、`serve`、`work` を、すべて Ctrl+C で止めます。共有 DB なら、すべてのホストで止めます。ほかの人の CLI の操作もやめてもらいます。新規依頼を止めても、登録した自動受付と定期予定は次回の起動時に動きます。停止した保存先で `./v2 -json inbox` を確認し、有効な設定の ID と版を控え、`./v2 intake-action ID -rev N -action pause` で休止します。読めない設定がある場合は先に保存先を確認します。
2. **片付けの前に `./v2 check -outstanding` で手順 3 の一覧を確認します。** 受付の休止では、既存の依頼も Jira の完了通知も止まりません。`work -drain` でも巡回、PR への書き込み、外部更新、通知が進みます。先にレビュー、追記、Jira 通知の反映を照合し、通知を送らない場合は照合後に該当する Jira 接続の `report` を無効にします。送信待ちが残ると、後で有効にしたときに送られ得ます。処理を終えるまで接続先の登録は消しません。

   一括依頼の停止は親で、外部作業の取消は [専用の操作](operations.md)で行います。通常の `queued` と `running` のうち続けない依頼を一時停止し、残りを人の判断待ちか完了まで進めます。`work -drain` は、一時停止した依頼のコンテナを片付け、残りの依頼では AI も呼びます。v2 が作った下書きの PR を[自動でレビュー](guide.md#pr-を作った後の自動レビュー)することもあるので、不要なら先に下書きを解除するか、PR を閉じます。納品済みでも [監査](audit.md)で AI を呼ぶ場合があります。続けるものがなく、実行環境も残っていなければ `work -drain` は不要です。実行権のエラーなら、まだどこかで `serve` か `work` が動いています。

   ```sh
   ./v2 list
   ./v2 pause ID
   ./v2 work -drain
   ```

   **`cleaning` と `stopping` の依頼には `pause` を使えません。** `stopping` は片付けだけで止まりますが、`cleaning` は片付けに続けて次の工程に進み、AI を呼ぶことがあります。続けないなら、`work -drain` の間に別のターミナルで `./v2 show ID` を見て、`queued` か `running` に変わったら `./v2 pause ID` で止めます。変わる前に確実に止める方法はありません。

3. 残っている仕事を、保存先の全件から探します。`list` は更新の新しい 200 件までなので、残りがないことの確認には使いません。

   ```sh
   ./v2 check -outstanding
   ```

   依頼は変えず、AI、GitHub、公開先、実行先にも接続しません。先に片付ける依頼があれば、一覧を出してエラーで終わります。**「履歴がありません」「依頼が 1 件もない」は、保存先の間違いを疑う表示で、残りがないという意味ではありません。** 「確認した保存先」、件数、「最後の更新」が、使っていたものと合うかも見ます。

   **正常に終わっても、外部への反映がなかったとは限りません。** 最後に「GitHub か外部の接続先での確認が必要な依頼」と出たら、対象の PR や接続先を人が確認します。確かめた後も同じ件数が出るので、結果は人が控えます。`-json` では `unverified` がこの件数です。

   | 表示 | 照合と片付け |
   |---|---|
   | PR を作れたか分からない | [公開の結果を照合](guide.md#公開の結果を確認できないとき)する。終わるまで、PR のマージ、クローズ、下書きの解除、ブランチの変更をしない。`./v2 reconcile ID -rev N` は、PR がなければ作ることがある。**v1.31.0 に戻した後には実行しない** |
   | ページに反映できたか分からない | 再送せずに、[ページの反映を照合](pages.md#cli-と復旧)する |
   | 有効な自動受付・定期予定 | 手順 1 のとおりに休止。停止前に取り込んだ依頼は別に確認する |
   | レビュー投稿の結果が不明 | [`review-reconcile ID -rev N`](pr-review.md) で既存の投稿を照合。再投稿しない |
   | PR への追記の結果が不明 | 対象の先端を確認し、`repair_pull.confirmed` が残る版だけ `repair-append ID -rev N -digest 確認済みの値` で照合。未反映が確定した後の再実行は新たな追記になる |
   | 外部更新の結果が不明 | `blocked` なら `operation-decision ID` に `{"revision":4,"action":"reconcile"}` を渡す。4 は対象の版に置き換える。`queued` ならそのまま。ほかの依頼と通知を手順 2 で確認後、`work -drain` で再送せずに照合する |
   | 依頼で許可したサービスへの反映が不明 | 取り消した依頼も含め、依頼の詳細と[接続先の変更履歴](linked-services.md#反映を確認できないとき)を人が照合する。結果が判明するまで再依頼しない |
   | Jira 通知の結果が不明 | `sending`、`unknown` の版だけ [`jira-report ID -rev N`](automation.md) で照合。`-missing` を付けない |
   | Jira 通知の送信待ち | 元の依頼とチケットを確認。未送信・`deferred` に対する `jira-report` は実際に送信する |
   | 反映が不明なまま照合を終えた | GitHub や接続先を確認して結果を控える。指摘への返信、追記、外部更新をやり直さない |
   | 保存内容を読めない | [バックアップから戻す](guide.md#保存内容が壊れたタスク)。戻せなければ、表示されたブランチと、公開先、実行先を人が確かめ、結果を控える |
   | 処理中か、片付けが終わっていない | 組合せ検証は親で回収し、監査の分析環境は元の依頼と納品版から `audit-cleanup` を使う。通常の `blocked` は `./v2 cleanup ID`、続けない `running` と `queued` は `./v2 pause ID` の後に、`./v2 work -drain` で片付ける。「片付けた後は queued」と出た依頼は、続けて AI を呼ぶことがあるので、手順 2 のとおりに止める。コンテナを直接消さない |
   | 実行待ち | `serve` か `work` を起動すると、AI を使う工程にも進む。続けない依頼は、起動する前に `./v2 pause ID` で止める。`ready` の [PR 方式](guide.md#pr-方式で受け取る)の依頼は、起動すると PR を作る。`pause` は使えないので、作らないなら `./v2 cancel ID` で取り消す |
   | PR の作成を始めたが、確定せずに終わった | 照合の後に `ready`（[以前の方式](guide.md#以前の方式で受け付けた依頼)では `approved`）へ戻った依頼も含む。公開し直さず、最後の公開か照合から 10 分以上あけて、表示されたブランチと PR を GitHub で確かめる。残った PR は、マージするか閉じる |
   | 人の判断待ち | 手順 6 で、取り消すか残すかを決める |

4. 履歴だけでは分からないものを、人が確かめます。1 行目は登録した Git と、規約に使うほかの Git ごとに、2 行目は作業対象ごとに実行します。3 行目は作業用、4 行目は PR を作るコンテナで、`serve`、`publish`、`reconcile` を動かした端末と、Docker を使う Manager の端末で実行します。

   ```sh
   git ls-remote --heads https://github.com/example/project-context.git 'sacty-v2/*' 'feat/issue-*-context-*'
   git ls-remote --heads https://github.com/example/warehouse.git 'feat/issue-*-sacty-*'
   docker ps -a --filter name=sacty-v2-
   docker ps -a --no-trunc --filter volume=/auth
   ```

   - 1 行目は、設定、規約、知識を変える提案です。ブランチは PR を閉じた後も残ることがあるので、GitHub で PR の状態を見ます。`write: direct` の規約は PR を作らないので、Git の履歴を見ます。
   - 2 行目のブランチ名の末尾は、依頼の ID の先頭 16 文字です。`./v2 show ID` で依頼と照らします。ブランチが消えていても、PR はマージ済みか、閉じた状態で残っていることがあります。GitHub では、閉じたものも含めて PR を探します。
   - 3 行目に出たコンテナは、直接消さず、どの依頼のものかを確かめます。Kubernetes では、実行先で同じ名前の Pod を探します。PR を作る Pod は `sacty-v2-git-` で始まり、その後に依頼の ID が続きます。
   - PR を作るコンテナには、手元の Docker では `sacty-v2-` の名前が付きません。4 行目のうち、コマンドが `timeout 120 /usr/local/bin/sacty-github` のものです。動いている間は PR が後からできることがあるので、消えてから GitHub を見ます。4 行目には、作業用や、ほかの製品のコンテナも出ることがあります。
   - **コンテナが見つからなくても、PR がないとは言えません。** コンテナを使わずに公開する設定もあります。PR の有無は GitHub で確かめます。

   コマンドが失敗したら、残りがないとは判断しません。

5. 必要な成果を `./v2 patch ID > 保存先.patch` で受け取ります。手順 7 で許可を外すと、戻すまで受け取れません。
6. v1.31.0 でやり直す通常の依頼と一括依頼の親は `./v2 cancel ID` で取り消します。外部作業は `operation-decision` の `cancel` を使います。取り消すと再開できません。v2 で後から続ける依頼は残し、v1.31.0 では始めません。**終えたら、`./v2 check -outstanding` をもう一度実行します。**
7. `~/.sacty-v2` をフォルダーごと複製して控え（共有 DB なら DB のバックアップを取り）、対象の URL を `git_access.repositories` から消します。ほかの対象を v2 で続けるなら、移した対象に動作しないことを確かめ、必要な受付だけ `intake-action ID -rev N -action resume` で再開してから起動します。
8. v2 で終えた Issue と、v2 に残す Issue から、v1.31.0 の取り込みのラベルを外します。開いている v2 の PR に、レビュー用のラベルやレビューの依頼がないかも見ます。残すと、v1.31.0 が取り込むことがあります。
9. v1.31.0 の元のプロジェクトの「対象」に、控えのとおりに加え直し、スケジュールタスクを戻します。

**手順 6 の確認が正常に終わり、「GitHub か外部の接続先での確認が必要な依頼」をすべて確かめ、手順 4 で見つけた PR とコンテナの扱いが決まるまで、7 から先に進みません。** 送信済みの処理は、`serve` を止めただけでは実行先で続きます。エラーのまま進めるのは、残りが以下に限られるときです。

- v2 で続けるほかの対象の「実行待ち」
- エージェントによる外部サービスの更新で結果が不明なもののうち、作業コンテナの終了を確かめ、人が接続先の履歴で反映の有無を照合し、依頼 ID、対象、確認した結果を控えたもの。自動で照合済みにはならないため、再送せず記録を保管します。確認できない場合は先に進みません
- Jira で通知の有無を確認し、結果と対象を控えた `unknown`。再送をせず、再開時も `-missing` は使わない
- 送らずに終える「Jira 通知の送信待ち」。対象と接続名を控え、その保存先では該当する接続の `report` を無効のままにする
- 戻せない「保存内容を読めない」記録で、ブランチ、公開先、実行先に何も残っていないと人が確かめたもの

v2 の履歴、ブランチ、PR、公開したページ、イメージは残ります。戻すために消す必要はありません。

## v2 を再開する

1. [対象を切り替える](#対象を切り替える)の 1 から 5 を、もう一度行います。
2. 同じ `v2` と同じ保存先のまま、消した URL を `git_access.repositories` に戻し、`./v2 serve` を起動します。
3. 自動受付の再開時は休止中の更新も対象になります。v1 で扱った Issue、PR、チケットのラベルやレビュー依頼を先に整理し、必要なものを `intake-action ID -rev N -action resume` で再開します。定期予定は休止中の分を補いません。
4. 一時停止した依頼は `./v2 resume ID`、許可を外して保留になった依頼は `./v2 retry ID` で続けます。その間に基準ブランチが進んでいたら、PR は作れません。最新の版から新しく依頼します。

保存内容が壊れた、保存先を読めないといったときは、[操作と復旧](guide.md#停止したとき)を参照してください。
