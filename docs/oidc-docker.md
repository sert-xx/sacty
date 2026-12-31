# 1 台の Linux で、ログインから成果まで動かす

ログインした人が依頼し、検証済みのパッチを受け取るまでの、運用者向けの手順です。ログインは [OIDC の構成](oidc.md)を使い、作業コンテナは同じホストの [Agent Manager](manager.md) が起動します。

```text
ブラウザ → HTTPS の入口 → oauth2-proxy → Sacty のコンテナ → 共有 DB
                                              │ 専用ディレクトリの Unix ソケット
                                              └ Manager（ホストの一般ユーザー） → Docker → 作業コンテナ
```

**この構成を通しで動かした確認は、まだありません。** 自動の試験で調べるのは、設定例どうしの整合までです。最初は、影響の小さいリポジトリで[順に確かめて](#6-ログインして成果を受け取る)ください。

## 構成を選ぶ

| 使い方 | 統括と画面 | 作業コンテナを起動するもの | 手順 |
|---|---|---|---|
| 1 人で手元で使う | 端末の `serve`。ログインも共有 DB も不要 | `serve` が、同じ端末の Docker に直接 | [Git のプロジェクトで始める](git-project.md) |
| 複数人で、1 台の Linux を使う | Docker のコンテナ | 同じホストの Manager が、Docker に | この資料 |
| 複数人で、クラスタを使う | Pod か Cloud Run | 統括に同居する Manager が、Kubernetes に | [Pod の雛形](oidc.md#kubernetes-で配置する)、[Cloud Run と GKE の雛形](cloud.md)。どちらも未検証 |

この資料の対象は、Linux に直接入れた通常の Docker Engine です。macOS と Windows の Docker Desktop、rootless や利用者 ID を変換する Docker、リモートの Docker は対象外です。ホストの Unix ソケットか、その所有者を、コンテナから同じように扱えないためです。SELinux を強制する環境は確かめていません。

## 用意するもの

| 対象 | 内容 |
|---|---|
| ホスト | Docker と Docker Compose v2、Node.js 24.22 以上、Git、[GitHub CLI](https://cli.github.com/)（`gh`）、展開した配布物。すぐ使える配布物でも、ソースでもよい |
| 実行する人 | Docker を操作できる、専用の一般ユーザー。Manager と 2 つのコンテナを、同じ利用者 ID で動かす |
| ログイン | [OIDC のアプリと HTTPS の入口](oidc.md#用意するもの)、[秘密値の 3 ファイル](oidc.md#秘密値を作る) |
| 共有 DB | 専用のユーザーが所有する、[空の PostgreSQL のデータベース](configuration.md#履歴と成果を保存する)。Sacty のコンテナから、証明書を検証できる TLS で接続できるもの |
| レジストリ | 作業イメージを置く場所 |
| Git | [プロジェクトの定義](git-project.md#コードを対象に加える)を置いた GitHub のリポジトリと、作業対象のリポジトリ |

資格情報は、使う場所だけに渡します。

| 渡す先 | 渡すもの |
|---|---|
| oauth2-proxy | 秘密値の 3 ファイルだけ |
| Sacty のコンテナ | `proxy-token`、DB の接続文字列、AI の認証、GitHub の読み取り用トークン |
| Manager | GitHub のトークン。AI の認証は、作業コンテナへ工程ごとに中継するだけで、設定しない |

- 統括の GitHub トークンには、登録した Git と作業対象の Contents の読み取りだけを許可します。Issue を取り込むなら、Issues の読み取りを加えます。
- Manager の GitHub トークンには、作業対象の Contents の読み取りだけを許可します。
- **どのコンテナにも Docker ソケットを渡しません。Manager のソケットも外部に公開しません。** Docker を操作できる人は、ホストの管理者と同じ権限を持ち、コンテナに渡した値も読めます。ホストにログインできる人を運用者に限ってください。

## 1. イメージを用意する

配布物のルートで実行します。`make service-image` は、すぐ使える配布物では[読み替え](../START.md#資料のコマンドを読み替える)が必要です。

```sh
make service-image
export IMAGE_PREFIX=registry.example.org/team/ IMAGE_TAG=1.0.0
sh scripts/images.sh build base nodejs
sh scripts/images.sh check base nodejs
for image in sacty-base sacty-nodejs; do
  docker push "$IMAGE_PREFIX$image:$IMAGE_TAG"
  docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE_PREFIX$image:$IMAGE_TAG"
done
```

最後に表示された `registry.example.org/team/…@sha256:…` を控えます。**Manager を通す構成では、タグだけのイメージを使えません。** 別のホストで構築したときは、控えた名前のまま `docker pull` で取得します。Manager は取得しません。

`sacty-v2-service:dev` は、統括のイメージです。同じホストで使うので、送る必要はありません。Manager、作業イメージと[版をそろえる](manager.md#版をそろえて更新する)ため、同じ配布物から作ります。

## 2. 設定とディレクトリを作る

```sh
mkdir -p -m 700 ~/sacty-team ~/sacty-team/manager
cp -n examples/oidc/sacty-v2.yaml ~/sacty-team/sacty-v2.yaml
```

コピーした[設定](../examples/oidc/sacty-v2.yaml)の次の値を直します。統括と Manager は、同じファイルを読みます。

| 項目 | 直す内容 |
|---|---|
| `git_access.repositories` | 登録する Git、別の Git にある規約、作業対象の URL |
| `environments`、`backends.manager` の `image` | 手順 1 で控えた名前。`backends.docker` には同じ値が入る |
| `providers` | [コードを送ってよい接続先](configuration.md#送る相手を決める)。例は OpenAI の API キー |

`socket` は変えません。ホストでは設定ファイルの隣の `manager/`、コンテナでは同じ場所をマウントした `/etc/manager/` を指します。

作業対象の `repositories.yaml` には、設定に登録した環境 `nodejs` と、その `selectable_checks` にある検証を書きます。

## 3. Manager を起動する

専用のターミナルを開き、配布物のルートで実行します。DB と AI の値は、このターミナルに設定しません。

```sh
printf 'Manager 用の GitHub トークン: '
stty -echo; IFS= read -r GH_TOKEN; stty echo; echo
export GH_TOKEN
bin/sacty-manager -config ~/sacty-team/sacty-v2.yaml -backend docker
```

`Sacty v2 Manager` とソケットの場所が表示されたら、そのまま動かしておきます。常駐させるときは、同じ利用者のサービスとして systemd などに登録してください。

## 4. 統括とプロキシを設定する

別のターミナルを同じ利用者で開き、配布物のルートで実行します。URL、アプリの ID、登録名は自分のものに直します。

```sh
export COMPOSE_FILE=examples/oidc/compose.yaml:examples/oidc/manager.compose.yaml
export SACTY_IMAGE=sacty-v2-service:dev
export SACTY_UID=$(id -u) SACTY_GID=$(id -g)
export SACTY_SETTINGS_FILE=$HOME/sacty-team/sacty-v2.yaml
export SACTY_MANAGER_DIR=$HOME/sacty-team/manager
export SACTY_OIDC_SECRETS=/absolute/path/to/oidc-secrets
export SACTY_V2_PUBLIC_ORIGIN=https://factory.example.org
export SACTY_OIDC_ISSUER=https://idp.example.org
export SACTY_OIDC_CLIENT_ID=sacty
export SACTY_TEAM_PROJECTS='{"stock":"https://github.com/example/project-context.git"}'
for name in SACTY_DB_DSN SACTY_AI SACTY_GITHUB_READ; do
  printf '%s: ' "$name"
  stty -echo; IFS= read -r value; stty echo; echo
  export "$name=$value"
done
unset value
```

- `SACTY_DB_DSN` は `postgres://sacty:パスワード@db.example.org/sacty`、`SACTY_AI` は `providers` に書いた認証の値、`SACTY_GITHUB_READ` は統括用の GitHub トークンです。
- `SACTY_TEAM_PROJECTS` には、名前と Git の URL だけを書きます。`https://` の URL を使ってください。Compose が、コンテナの中だけで `SACTY_PROJECTS_JSON` として渡します。端末で直接 `SACTY_PROJECTS_JSON` を設定すると、そこから起動する別の CLI にも渡るため、名前を分けています。
- プロキシのイメージを替えるときは、`SACTY_OIDC_PROXY_IMAGE` も指定し、[先に検査](oidc.md#イメージを選んで確かめる)します。
- `docker compose` は、実行するたびにこれらの値を読みます。後の操作も、同じ値を設定したターミナルで行います。秘密の値も残るので、ほかの用途には使わず、終わったら閉じます。

## 5. 確かめてから起動する

```sh
docker compose config --quiet
docker compose run --rm --no-deps sacty -config /etc/sacty-v2.yaml check
docker compose run --rm --no-deps sacty -config /etc/sacty-v2.yaml projects stock
docker compose up -d
docker compose logs sacty
```

`config` の `--quiet` は外さないでください。外すと、秘密の値が画面に表示されます。`check` では、「AI の送信先」が送ってよい相手だけかを見ます。`projects stock` は DB と Git に接続し、最初の 1 回は DB に表を作ります。「要対応」と使えない作業対象がないことを確かめてから起動してください。ログに公開先の URL が出たら、HTTPS の入口を `127.0.0.1:4180` につなぎます。

## 6. ログインして成果を受け取る

次の順に確かめると、止まったときに原因を絞れます。

1. **ログイン**　公開先を開き、[ログインを確かめます](oidc.md#ログインを確かめる)。
2. **Manager**　**新しい依頼** で **プロジェクト** を選び、**ほかの種類 → 作業環境を事前に確認** で作業対象を確かめて登録します。AI を呼ばずに、Manager への接続、イメージ、GitHub からの取得、変更前の検証を確かめられます。実行先は `manager` のままにします。
3. **AI**　種類で「開発 · 提案を先に承認」を選び、小さな変更を依頼します。届いた提案を承認すると、実装、検証、レビューに進みます。
4. **成果**　差分と検証の記録を読み、「パッチを保存」で受け取ります。ここまでの構成では PR を作れないので、依頼は合格した後に、その理由を示して止まります。作業対象の複製で `git apply --check` を実行し、適用できることを確かめます。
5. **記録**　依頼の「履歴」で、作成者と、提案を承認した人が正しいことを確かめます。`docker compose restart` の後も、依頼と記録が残ることを確かめます。

### ドラフト PR も作る

[公開先の条件と止め方](git-project.md#manager-から-pr-を作る)を確かめてから、手順 3 のターミナルで Manager を止め、手順 4 と同じ登録と `-publish` を付けて起動し直します。作業対象を運用設定の `projects` に書き足す必要はありません。

```sh
SACTY_PROJECTS_JSON='{"stock":"https://github.com/example/project-context.git"}' \
  bin/sacty-manager -config ~/sacty-team/sacty-v2.yaml -backend docker -publish
```

その後は、開発の依頼が合格すると、[差分の承認を待たずに PR を作ります](guide.md#pr-方式で受け取る)。トークンの権限は次のように変えます。

- **Manager**　作業対象の Contents と Pull requests の書き込みを加えます。公開先を確かめるために登録した Git も読むので、非公開なら、その Contents の読み取りも必要です。
- **統括**　できた PR とコメントを読むために、Pull requests の読み取りを加えます。統括のアカウントが対象に書き込めないと、[投稿者の権限を確かめられず](settings.md#pr-を作る先と止め方)、コメントを自動レビューに使えないことがあります。

## 変更と停止

| したいこと | 操作 |
|---|---|
| 設定ファイルを変える | `docker compose stop`、Manager の再起動、`docker compose start` の順。[受付済みの依頼への影響](settings.md#変更の効き方)を先に確かめる |
| 登録、認証、イメージを変える | 手順 4 の値を直し、`docker compose up -d`。[Manager にも登録を渡している](#ドラフト-pr-も作る)なら、登録を変えるときは `docker compose stop` の後に、同じ登録で Manager を先に起動し直す |
| 新しい版にする | [更新の順序](manager.md#版をそろえて更新する)に沿って、サービス、Manager、作業イメージを一緒に替える |
| ホストを再起動した後に戻す | Manager を起動してから、手順 4 の値を設定したターミナルで `docker compose up -d` |
| 止める | `docker compose down` の後に、Manager を Ctrl+C で止める。DB と設定は残る |

`~/sacty-team/manager` を作り直したときは、`docker compose up -d --force-recreate` でコンテナも作り直します。

## つながらないとき

| 表示 | 確かめること |
|---|---|
| `@sha256` ダイジェストを指定してください | 設定の `image` をすべて、手順 1 で控えた名前に直したか |
| 専用のソケット用ディレクトリを 0700 で用意してください | `manager/` の所有者が Manager の利用者で、ほかの利用者に権限がないか |
| 同じイメージを使う管理先と接続先を指定してください | `backends` の `manager` と `docker` が同じ `image` か |
| 実行先と通信できません | Manager が動いているか、`SACTY_MANAGER_DIR` が設定ファイルの隣の `manager/` か |
| 実行先にアクセスできません | `SACTY_UID` が Manager の利用者と同じか、Manager を設定の変更後に再起動したか、作業対象が `git_access.repositories` にあるか |
| 実行イメージが見つからない | 控えた名前のイメージが、`docker image inspect` で見つかるか |
| 認証できません | 統括のトークンで、登録した Git を読めるか |

ログインの問題は [OIDC の表](oidc.md#運用する)、依頼が止まったときは[操作と復旧](guide.md#停止したとき)を参照してください。
