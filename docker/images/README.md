# 言語別の作業イメージ

Sacty のワーカーに言語ごとの道具を加えたイメージです。CI か運用者が事前に構築し、検査してから登録します。コンテナの起動時には何も構築・取得しません。

| イメージ | 親 | 内容 |
|---|---|---|
| `sacty-base` | Node.js の公式イメージ | [標準ワーカー](../Dockerfile)（`worker` ターゲット）。Git、GitHub CLI、ripgrep、Node.js、npm、tini、Claude Code、Codex CLI |
| `sacty-nodejs` | `sacty-base` | ネイティブ拡張の構築に使う g++、make、Python |
| `sacty-nodejs-playwright` | `sacty-nodejs` | Playwright と Chromium |
| `sacty-java` | `sacty-base` | JDK と Maven |
| `sacty-go` | `sacty-base` | Go、gcc、make |
| `sacty-python` | `sacty-base` | Python と pip |

## 構築と検査

Docker（BuildKit）、Node.js 24.22 以降、npm、Make を使います。リポジトリのルートで実行します。`base` の構築では、先に手元でワーカーのプログラムを 1 ファイルにまとめます。このファイルは CPU の種類によりません。

```sh
sh scripts/images.sh build
sh scripts/images.sh check
```

名前を付けると対象を絞れます。例は `sh scripts/images.sh build base java` です。書いた順に構築するので、`base` は先頭に置きます。

`check` はワーカーの既定と同じ制限（一般ユーザー、読み取り専用、通信なし、メモリ 2 GiB）で、道具の起動と小さなプログラムの構築・テストを行います。ソース、ホーム、一時ファイルのディレクトリもワーカーと同じように分けます。Playwright では Chromium を起動し、画面を操作して撮影し、終了後にプロセスが残らないことまで確認します。

親を失って終了したプロセスは、コンテナの init が回収します。Docker では `--init` を使います。Kubernetes にはこの指定がないため、`/usr/local/bin/sacty-runtime` が最初のプロセスになったときだけ、イメージ内の `tini` を挟みます。Pod の設定は不要です。

スクリプト自体の試験は `sh scripts/test-images.sh` で、Docker は不要です。

## 版、親、ミラーを変える

環境変数で指定します。未設定か空なら Dockerfile の既定値を使います。

| 変数 | 用途 |
|---|---|
| `IMAGE_PREFIX`、`IMAGE_TAG` | 出力名。例は `registry.example.com/team/` と `1.0.0-amd64`。既定は接頭辞なしと `dev` |
| `ARCH` | `amd64` または `arm64`。既定は Docker サーバーと同じ |
| `SACTY_PARENT_IMAGE` | `sacty-base` の親。標準ワーカーの構築引数 `BASE_IMAGE` に渡す。Node.js の版もここで決まる |
| `SACTY_BASE_IMAGE` | 構築済みの `sacty-base` か、それを継いだ独自イメージ。指定すると `sacty-base` を構築せず、言語別イメージの親にする |
| `SACTY_JAVA_IMAGE` | `/opt/java/openjdk` と `/usr/share/maven` を持つイメージ |
| `SACTY_GO_IMAGE` | `/usr/local/go` を持つイメージ |
| `SACTY_PYTHON_IMAGE` | `/usr/local` に Python を持つイメージ。`sacty-base` の親と同じ Debian の世代を選ぶ |
| `SACTY_PLAYWRIGHT_VERSION` | 対象プロジェクトの Playwright と同じ版 |
| `SACTY_PLAYWRIGHT_DOWNLOAD_HOST`、`SACTY_GH_RELEASES` | ブラウザと GitHub CLI の取得元 |
| `SACTY_CODEX_VERSION`、`SACTY_CLAUDE_VERSION` | AI CLI の版 |

- 構築引数になるのは `SACTY_` で始まる変数だけです。`CODEX_VERSION` のような一般的な名前の環境変数がほかの用途で設定されていても、版は変わりません。
- `SACTY_PARENT_IMAGE` は Debian 系で、`/usr/local` に Node.js 24.22 以降と npm があるものを使います。apt、npm、pip のミラーや独自の証明書をこの親に設定すると、6 種すべてに引き継がれます。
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

名前を付けない `build` と `check` は、親を除く 5 種を対象にします。`build base` との併用はエラーです。

## 複数の CPU 向けに公開する

CPU ごとに、同じ種類のマシンで構築と検査を行います。

```sh
export IMAGE_PREFIX=registry.example.com/team/ IMAGE_TAG=1.0.0-amd64 ARCH=amd64
sh scripts/images.sh build
sh scripts/images.sh check
docker push registry.example.com/team/sacty-java:1.0.0-amd64
```

`arm64` も同様に公開したら、一つの名前にまとめます。

```sh
docker buildx imagetools create -t registry.example.com/team/sacty-java:1.0.0 \
  registry.example.com/team/sacty-java:1.0.0-amd64 \
  registry.example.com/team/sacty-java:1.0.0-arm64
```

言語別イメージは手元の `sacty-base` を親にします。`docker-container` ドライバーのビルダーからは手元のイメージが見えません。その場合は公開済みの親を `SACTY_BASE_IMAGE` に指定します。

## プロジェクトの依存を用意する

検証は既定で通信できず、依頼の実行中にイメージを構築することもありません。プロジェクトの依存は、言語別イメージを継いだイメージに先に入れておきます。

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

## 作業環境に登録する

依存を入れたイメージを、[作業環境](../../docs/environments.md)の `image` に指定します。Kubernetes と Agent Manager ではダイジェストが必要です。

```yaml
environments:
  python:
    image: shop-python:dev
    requires: [requirements.txt]
    checks:
      - [python3, -m, unittest]
  browser:
    image: shop-browser:dev
    requires: [package.json, package-lock.json]
    checks:
      - [sacty-playwright, sacty-npm, playwright, test, --workers=1]
```

- 検証コマンドに届くイメージの環境変数は `PATH` だけです。派生イメージで `ENV` を追加しても、ほかの値は使えません。Playwright は `sacty-playwright` を先頭に付けて、ブラウザの場所を渡します。
- ブラウザの並列数を増やすときは、メモリとプロセス数（256）の上限に注意してください。
