# 言語別の作業イメージ

Sacty のワーカーに言語ごとの道具を加えたイメージです。CI か運用者が事前に構築し、検査してから登録します。コンテナの起動時には何も構築・取得しません。

| イメージ | 親 | 内容 |
|---|---|---|
| `sacty-base` | Node.js の公式イメージ | [標準ワーカー](../Dockerfile)（`worker` ターゲット）。Git、GitHub CLI、ripgrep、Node.js、npm、tini、Claude Code、Codex CLI |
| `sacty-nodejs` | `sacty-base` | ネイティブ拡張の構築に使う g++、make、Python |
| `sacty-nodejs-playwright` | `sacty-nodejs` | Playwright と Chromium |
| `sacty-java` | `sacty-base` | JDK、Maven とその標準のプラグイン、JUnit 5 |
| `sacty-go` | `sacty-base` | Go、gcc、make |
| `sacty-python` | `sacty-base` | Python と pip |

## 構築と検査

Docker（BuildKit）、Node.js 26.15.1 以降、npm、Make を使います。リポジトリのルートで実行します。`base` の構築では、先に手元でワーカーのプログラムを 1 ファイルにまとめます。このファイルは CPU の種類によりません。すぐ使える配布物では、同梱の `bin/sacty-runtime` をそのまま使うので、npm と Make は不要です。

```sh
sh scripts/images.sh build
sh scripts/images.sh check
```

名前を付けると対象を絞れます。例は `sh scripts/images.sh build base java` です。書いた順に構築するので、`base` は先頭に置きます。

`check` は、ワーカーの既定の制限（一般ユーザー、読み取り専用、メモリ 2 GiB）に通信なしの条件を加え、道具の起動と小さなプログラムの構築・テストを行います。ソース、ホーム、一時ファイルのディレクトリもワーカーと同じように分けます。Playwright では Chromium を起動し、画面を操作して撮影し、終了後にプロセスが残らないことまで確認します。Java では `mvn test` が、正しいコードで合格し、誤ったコードでテストの失敗を報告することを確認します。

親を失って終了したプロセスは、コンテナの init が回収します。Docker では `--init` を使います。Kubernetes にはこの指定がないため、`/usr/local/bin/sacty-runtime` が最初のプロセスになったときだけ、イメージ内の `tini` を挟みます。Pod の設定は不要です。

スクリプト自体の試験は、ソースの一式で `sh scripts/test-images.sh` を実行します。Docker は不要です。

### 検査した実物を記録する

イメージを使う人に中身を伝えるときは、`check` の代わりに `record` を使います。同じ検査を行い、合格したイメージの記録を標準出力に書きます。

```sh
sh scripts/images.sh record > ../images-arm64.jsonl
```

1 行が 1 つのイメージの JSON です。1 つでも検査に落ちると何も書かず、0 以外の終了コードで終わります。

| 項目 | 内容 |
|---|---|
| `name`、`image` | 標準の名前と、検査で指定した参照 |
| `id` | 検査した実物の、この Docker でのイメージ ID |
| `platform` | イメージ内で確かめた CPU の種類。`linux/amd64` か `linux/arm64` |
| `runtime_sha256` | イメージ内の Runtime の SHA-256 |
| `tools` | 道具ごとに、版を表示させた出力の最初の行。Chromium は Playwright の版で決まるため、別には書かない |

- Runtime が手元の `bin/sacty-runtime` と違うイメージは記録しません。CLI やサーバーと一緒に配る `bin` を置いて実行してください。すぐ使える配布物では、`RELEASE.json` にある `bin/sacty-runtime` の値と `runtime_sha256` が同じなら、その版の Runtime です。
- Docker と違う種類の CPU を `ARCH` に指定すると断ります。CPU ごとに、同じ種類のマシンで記録します。
- 親のイメージと構築引数は、実物から確かめられないため書きません。レジストリのダイジェストは[公開した後に決まる](#複数の-cpu-向けに公開する)ため、これも書きません。
- `image` にはレジストリの名前が入ります。社外に渡す前に確認してください。

## 版、親、ミラーを変える

環境変数で指定します。未設定か空なら Dockerfile の既定値を使います。

| 変数 | 用途 |
|---|---|
| `IMAGE_PREFIX`、`IMAGE_TAG` | 出力名。例は `registry.example.com/team/` と `1.0.0-amd64`。既定は接頭辞なしと `dev` |
| `ARCH` | `amd64` または `arm64`。既定は Docker サーバーと同じ |
| `SACTY_PARENT_IMAGE` | `sacty-base` の親。標準ワーカーの構築引数 `BASE_IMAGE` に渡す。Node.js の版もここで決まる |
| `SACTY_BASE_IMAGE` | 構築済みの `sacty-base` か、それを継いだ独自イメージ。指定すると `sacty-base` を構築せず、言語別イメージの親にする |
| `SACTY_JAVA_IMAGE` | `/opt/java/openjdk` と、`/usr/share/maven` に Maven 3.9 系を持つイメージ |
| `SACTY_GO_IMAGE` | `/usr/local/go` を持つイメージ |
| `SACTY_PYTHON_IMAGE` | `/usr/local` に Python を持つイメージ。`sacty-base` の親と同じ Debian の世代を選ぶ |
| `SACTY_PLAYWRIGHT_VERSION` | 対象プロジェクトの Playwright と同じ版 |
| `SACTY_PLAYWRIGHT_DOWNLOAD_HOST`、`SACTY_GH_RELEASES` | ブラウザと GitHub CLI の取得元 |
| `SACTY_CODEX_VERSION`、`SACTY_CLAUDE_VERSION` | AI CLI の版 |

- 構築引数になるのは `SACTY_` で始まる変数だけです。`CODEX_VERSION` のような一般的な名前の環境変数がほかの用途で設定されていても、版は変わりません。
- 規約にある[コマンドの禁止](../../docs/git-project.md#codex-cli-のコマンドの禁止)は、Codex CLI が拒否します。既定と違う版では、同じように拒否するかを確かめていません。禁止に頼るなら、既定の版を使ってください。
- `SACTY_PARENT_IMAGE` は Debian 系で、`/usr/local` に Node.js 26.15.1 以降と npm があるものを使います。apt、npm、pip のミラーや独自の証明書をこの親に設定すると、6 種すべてに引き継がれます。
- Maven はこの親の設定を使いません。構築時の取得元は既定で Maven Central です。ミラー、プロキシ、独自の証明書が必要なら、`SACTY_JAVA_IMAGE` に指定するイメージの `/usr/share/maven/conf/settings.xml` と、JDK の証明書ストアに設定します。
- 外部から取得する親と言語のイメージは、既定で `名前:タグ@sha256:ダイジェスト` に固定しています。変えるときも同じ形で指定してください。ダイジェストは `docker buildx imagetools inspect 名前:タグ` で確認できます。複数の CPU に対応した索引のダイジェストを使います。
- 認証情報を構築引数や親イメージに入れないでください。イメージの履歴に残ります。

### 構築済みの親を使う

`SACTY_BASE_IMAGE` を指定すると、`check base` は指定した親そのものを検査します。検査は手元のイメージだけを使うので、先に取得します。

```sh
export SACTY_BASE_IMAGE=registry.example.com/team/sacty-base:1.0.0@sha256:ダイジェスト
docker pull "$SACTY_BASE_IMAGE"
sh scripts/images.sh check base
sh scripts/images.sh build
sh scripts/images.sh check
```

名前を付けない `build`、`check`、`record` は、親を除く 5 種を対象にします。`build base` との併用はエラーです。

## 複数の CPU 向けに公開する

Sacty は構築済みのイメージを公開していません。自分で構築するか、組織で構築したものをレジストリから取得します。スクリプトは送信しないので、`docker push` は運用者が実行します。

CPU ごとに、同じ種類のマシンで構築、検査、記録を行います。

```sh
export IMAGE_PREFIX=registry.example.com/team/ IMAGE_TAG=1.0.0-amd64 ARCH=amd64
sh scripts/images.sh build
sh scripts/images.sh record > ../images-amd64.jsonl
docker push registry.example.com/team/sacty-java:1.0.0-amd64
```

`arm64` も同様に公開したら、一つの名前にまとめます。

```sh
docker buildx imagetools create -t registry.example.com/team/sacty-java:1.0.0 \
  registry.example.com/team/sacty-java:1.0.0-amd64 \
  registry.example.com/team/sacty-java:1.0.0-arm64
docker buildx imagetools inspect registry.example.com/team/sacty-java:1.0.0
```

最後のコマンドが表示する `Digest` が、まとめた名前のダイジェストです。CPU ごとの記録と一緒に、`名前:タグ@sha256:ダイジェスト` の形で使う人に渡します。

| 識別 | 指すもの | 使う場所 |
|---|---|---|
| タグ | 名前。後で別の実物に替わることがある | 手元の Docker |
| イメージ ID | 手元の Docker にある実物。同じ内容でも、Docker の保存方式によって値が違うことがある | 同じホストの Docker |
| レジストリのダイジェスト | レジストリに置いた実物。複数の CPU をまとめた名前では、その索引 | 取得、Kubernetes、Agent Manager |

- 構築しただけのイメージに、レジストリのダイジェストはありません。保存方式によっては `docker image inspect` の `RepoDigests` に値が出ますが、公開した証拠にはなりません。
- イメージを配ると、Claude Code、Codex CLI、JDK、Chromium など、中の道具も再配布することになります。レジストリの公開範囲を決める前に、それぞれの利用条件を確認してください。

言語別イメージは手元の `sacty-base` を親にします。`docker-container` ドライバーのビルダーからは手元のイメージが見えません。その場合は公開済みの親を `SACTY_BASE_IMAGE` に指定します。

### 取得したイメージを確かめる

ダイジェストはイメージごとに違うので、1 つずつ取得して記録します。`base` では、代わりに [`SACTY_BASE_IMAGE`](#構築済みの親を使う) で指定します。

```sh
export IMAGE_PREFIX=registry.example.com/team/ IMAGE_TAG=1.0.0@sha256:ダイジェスト
docker pull "${IMAGE_PREFIX}sacty-java:$IMAGE_TAG"
sh scripts/images.sh record java
```

渡された記録の、同じ CPU の行と比べます。`platform`、`runtime_sha256`、`tools` が同じなら、使う道具の版と Runtime はそろっています。`id` は違うことがあります。内容全体が同じことは、ダイジェストを指定した取得で確かめます。

Docker で標準の作業環境として使うなら、標準の名前を付けます。手元に同じ名前のイメージがあれば、名前だけが付け替わります。その名前を v1.31.0 が使っている端末では付け替えず、取得した名前を[作業環境に登録](../../docs/coexist-v1.md#作業イメージの名前を分ける)してください。

```sh
docker tag "${IMAGE_PREFIX}sacty-java:$IMAGE_TAG" sacty-java:dev
```

## プロジェクトの依存を用意する

依頼の実行中にイメージを構築することはありません。プロジェクトの依存は、言語別イメージを継いだイメージに先に入れておきます。[検証中に通信できるか](../../docs/configuration.md#検証中の通信)は実行先で変わり、標準の構成では止まりません。不足した依存を検証中に取得して合格することもあるので、合格だけで依存がそろったと判断しないでください。

npm の依存は、同梱の [Dockerfile.npm](../Dockerfile.npm) で追加できます。`inputs` に置くファイルは[作業イメージの準備](../../docs/environments.md#作業イメージを事前に用意する)を参照してください。

```sh
docker build --build-context inputs=依存定義のディレクトリ \
  --build-arg WORKER_IMAGE=sacty-nodejs-playwright:dev \
  -t shop-browser:dev -f docker/Dockerfile.npm docker
```

ほかの言語では、次のような Dockerfile を用意します。

```dockerfile
FROM registry.example.com/team/sacty-python:1.0.0
USER root
COPY requirements.txt /opt/project/
RUN pip install --no-cache-dir -r /opt/project/requirements.txt
USER 1000:1000
```

ホームは実行のたびに空の状態で作られます。依存は `/opt` や `/usr/local` など、ホームと `/tmp` 以外に置いてください。

### Java の検証を用意する

`sacty-java` だけで検証できるのは、小さな Maven プロジェクトです。構築時に[見本](java/pom.xml)のテストを一度実行し、Maven が取得したものを `/opt/maven-repository` に残しています。

| 対象 | `sacty-java` のまま通信なしで検証できるか |
|---|---|
| 直下に `pom.xml` がある jar 形式で、プラグインの版を書かず、依存がないか、見本と同じ版の JUnit 5 だけ | できる |
| ほかの依存、別の版の JUnit、親の POM、版を指定したプラグインを使う | できない。下の手順で依存を入れる |
| Gradle、Maven Wrapper を使う | できない。Gradle はイメージになく、Wrapper は Maven 自体を取得する |

依存を入れるには、信頼できるプロジェクトのソースを `project` に置き、構築時に一度テストを実行します。テスト用の部品には実行時に初めて決まるものがあるため、依存の一覧を取得するだけでは不足することがあります。

```dockerfile
FROM sacty-java:dev
USER root
COPY project/ /tmp/project/
RUN cd /tmp/project \
  && MAVEN_SKIP_RC=1 mvn --batch-mode --strict-checksums -Dmaven.repo.local=/opt/maven-repository test \
  && rm -rf /tmp/project \
  && chmod -R a+rX /opt/maven-repository
USER 1000:1000
```

`mvn` は検証のときも `/opt/maven-repository` を読むので、検証コマンドに保存先を書く必要はありません。登録するイメージを替えても、標準の `java` と同じ名前と検証を使えます。

```yaml
environments:
  java:
    image: shop-java:dev
    tools: { java: "21", maven: "3.9", node: "26.15.1" }
    requires: [pom.xml]
    selectable_checks:
      - [mvn, --batch-mode, --offline, test]
```

プロジェクトの定義では、同じ検証を対象の `checks` に選びます。最初の依頼の前に、[変更前の検証](../../docs/environments.md#登録と準備)が通ることを確かめてください。`pom.xml` の依存やプラグインを変えるときは、イメージを作り直します。

- 非公開の取得元の認証は、BuildKit の secret として構築時だけ渡します。イメージの中に残さないでください。
- `--strict-checksums` で見つかるのは転送中の破損です。取得元が正しいことの証明にはなりません。
- イメージをレジストリで配ると、入っているプラグインと依存も再配布することになります。それぞれのライセンスを確認してください。

## 作業環境に登録する

既定の名前と版で構築した 6 種は、運用設定で `backends` と `environments` を省けば、[標準の作業環境](../../docs/settings.md#運用設定を省いたとき)として使えます。

それ以外では、依存を入れたイメージを[作業環境](../../docs/environments.md)の `image` に指定します。`tools` には、検証で使う道具と版をすべて書きます。標準の 6 種に入っている実際の版は、[`record`](#検査した実物を記録する) で確かめられます。書いていない道具はないものとして扱い、`tools` を省くと不明として扱います。Kubernetes と Agent Manager ではダイジェストが必要です。

```yaml
environments:
  python:
    image: shop-python:dev
    tools: { python: "3.13", node: "26.15.1" }
    requires: [requirements.txt]
    checks:
      - [python3, -m, unittest]
  browser:
    image: shop-browser:dev
    tools: { node: "26.15.1", playwright: "1.66.1", sacty-npm: "" }
    requires: [package.json, package-lock.json]
    checks:
      - [sacty-playwright, sacty-npm, playwright, test, --workers=1]
```

- 検証コマンドに届くイメージの環境変数は `PATH` だけです。派生イメージで `ENV` を追加しても、ほかの値は使えません。Playwright は `sacty-playwright` を先頭に付けて、ブラウザの場所を渡します。
- ブラウザの並列数を増やすときは、メモリとプロセス数（256）の上限に注意してください。
