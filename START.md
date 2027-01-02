# はじめに / Getting started

[日本語](#日本語) · [English](#english)

## 日本語

macOS か Linux で、Node.js 26.15.1 以降、Git、起動済みのローカル Docker を用意し、すぐ使える配布物を展開した場所で実行します。`npm install` とビルドは不要です。

```sh
bin/sacty-v2 version
sh demo.sh
```

初回だけ、Node.js のベースイメージを取得してデモ用の作業イメージを作ります。表示された URL を開いた後の操作は [README](README.md#まず試す) にあります。画面の言語は、上部の **表示言語** で日本語と英語から選べます。Ctrl+C で止め、同じコマンドで続きから再開します。

[実プロジェクトの登録と設定](README.md#実プロジェクトで使う)を済ませたら、`sacty-v2.yaml` を置いた展開先で `bin/sacty up` を実行します。`bin` にパスが通っていれば `sacty up` でも起動できます。

デモの後は、[利用者ガイド](docs/user/README.md)か[資料の目次](docs/README.md)に進んでください。

- **中身を確かめる**　`RELEASE.json` に、版、元のコミット、全ファイルの SHA-256 があります。
- **消す**　デモを止め、展開したディレクトリを削除します。イメージは `docker image rm sacty-v2-demo:dev` で消します。
- **利用条件**　`LICENSE`、`LICENSE.Kouba`、`THIRD_PARTY_NOTICES.txt`。

### 資料のコマンドを読み替える

すぐ使える配布物に Makefile はありません。資料の `make` は、次のように読み替えます。

| 資料のコマンド | すぐ使える配布物での操作 |
|---|---|
| `make build` | 不要 |
| `make demo` | `sh demo.sh` |
| `make demo-setup` | `sh demo.sh` を実行し、URL が表示されたら Ctrl+C で止める |
| `make image` | `docker build --target worker -t sacty-v2-worker:dev -f docker/Dockerfile .` |
| `make service-image` | `docker build --target service -t sacty-v2-service:dev -f docker/Dockerfile .` |

`ARCH=amd64` の指定は `--platform linux/amd64` に、`WORKER_IMAGE` の指定は `-t` の値に替えます。

入っているスクリプトは `demo.sh`、`scripts/demo.sh`、`scripts/images.sh`、`scripts/oidc/render.sh` です。**ほかの `make` と `scripts/` は検査や再配布に使うもので、ソースの配布物（`-source`）だけで動きます。** `apps/`、`packages/`、`scripts/` のコードへのリンクも、ソースで開きます。ソースでは `make build` で組み立て、`make check` で検査し、`make dist` で配布物を作り直せます。`make dist` は npm の依存を取得します。

## English

You need macOS or Linux, Node.js 26.15.1 or later, Git, and a running local Docker. Run this where you extracted the ready-to-use archive. It needs neither `npm install` nor a build.

```sh
bin/sacty-v2 version
sh demo.sh
```

The first start downloads the Node.js base image and builds the demo work image. Open the printed URL and follow the [README](README.en.md#try-the-demo). You can switch the console between English and Japanese under **Display language** at the top. The messages in the terminal are in Japanese. Stop with Ctrl+C, and run the same command to continue.

After [setting up a real project](README.en.md#use-a-real-project), run `bin/sacty up` from the extracted directory where you put `sacty-v2.yaml`. If `bin` is on your `PATH`, run `sacty up`.

After the demo, go on to the [user guide](docs/user/README.en.md) or the [list of documents](docs/README.md#english).

- **Check the contents**　`RELEASE.json` lists the version, the source commit and the SHA-256 of every file.
- **Remove**　Stop the demo and delete the extracted directory. Remove the image with `docker image rm sacty-v2-demo:dev`.
- **Terms**　`LICENSE`, `LICENSE.Kouba` and `THIRD_PARTY_NOTICES.txt`.

### Commands in the documents

The ready-to-use archive has no Makefile. Replace the `make` commands in the documents as follows.

| In the documents | With the ready-to-use archive |
|---|---|
| `make build` | Not needed |
| `make demo` | `sh demo.sh` |
| `make demo-setup` | Run `sh demo.sh` and stop it with Ctrl+C when it prints the URL |
| `make image` | `docker build --target worker -t sacty-v2-worker:dev -f docker/Dockerfile .` |
| `make service-image` | `docker build --target service -t sacty-v2-service:dev -f docker/Dockerfile .` |

For `ARCH=amd64`, add `--platform linux/amd64`. For `WORKER_IMAGE`, change the value of `-t`.

The scripts in this archive are `demo.sh`, `scripts/demo.sh`, `scripts/images.sh` and `scripts/oidc/render.sh`. **All other `make` commands and `scripts/` are for tests and packaging. They only work in the source archive (`-source`).** Open links to code in `apps/`, `packages/` and `scripts/` there as well. In the source, `make build` builds, `make check` tests, and `make dist` creates the archives again. `make dist` downloads the npm dependencies.
