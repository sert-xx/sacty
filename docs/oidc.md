# OIDC でログインした利用者を識別する

複数人で使う Sacty の前に、公式の [oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/) を置く構成です。依頼ごとに、登録した人と、その後に操作した人が、ログインした本人として別々に残ります。1 人で手元で使う場合は不要です。

```text
ブラウザ → HTTPS の入口 → oauth2-proxy :4180 → Sacty 127.0.0.1:8080
                              │ 同じコンテナネットワークか Pod の中
                              └ OIDC の発行元
```

- Sacty は、ループバックからの接続と、プロキシだけが付ける証明の両方を求めます。**Sacty のポートは公開しません。**
- プロキシは、外から送られた `X-Sacty-*` を消してから、ログインで確認した `sub` と表示名を書きます。ログインしていなければ、API には 401 を返し、画面からはログインに進みます。
- メールアドレスは要求しません。アクセストークン、ID トークン、Cookie は Sacty に渡りません。
- プロキシに、クラスタや Docker を操作する権限は不要です。

設定は [Cookie とログイン](../examples/oidc/oauth2-proxy.cfg)と[発行元とヘッダー](../examples/oidc/alpha.yaml)の 2 つのファイルで、どの配置でも同じものを使います。

## 用意するもの

OIDC の発行元に、シークレットを持つ Web アプリとして登録します。認可コードフローを使い、リダイレクト先は `https://公開ホスト/oauth2/callback` です。**ログインできる人は、発行元の側で絞ってください。** プロキシは、このアプリにログインできた人を全員通します。

| 環境変数 | 内容 |
|---|---|
| `SACTY_V2_PUBLIC_ORIGIN` | 公開する HTTPS のオリジン。末尾に `/` を付けない |
| `SACTY_OIDC_ISSUER` | 発行元の URL。発行元が公開する `issuer` と同じ文字列。Sacty とプロキシで同じ値にする |
| `SACTY_OIDC_CLIENT_ID` | 登録したアプリの ID |
| `SACTY_OIDC_PROXY_IMAGE` | プロキシのイメージ全体。省略時は公式の固定版 |

接続トークン（`-token-ref`、`SACTY_V2_ACCESS_REF`）は指定しません。HTTPS の入口は `Host` を変えずに送ります。入口が `Authorization` を付ける構成では、資格情報の混在として Sacty が拒否します。

### 共有 DB を用意する

この構成では、PostgreSQL か MySQL の空の専用データベースが必要です。更新中に 2 つの Sacty が同時に動いても、依頼を二重に進めないためです。指定がなければ起動しません。[保存先の設定](configuration.md#履歴と成果を保存する)に沿って、Sacty の設定ファイルには接続文字列の参照だけを書きます。

```yaml
database: { driver: postgres, dsn: "env:SACTY_DB_DSN" }
```

接続文字列は、例えば `postgres://sacty:パスワード@db.example.org/sacty` です。ループバック以外の DB には、既定で証明書を検証する TLS で接続します。

### 発行元が独自の認証局を使う場合

発行元の証明書が独自の認証局によるものなら、認証局の証明書（PEM）をプロキシにマウントし、プロキシの環境変数 `SSL_CERT_FILE` でその場所を指定します。証明書の検証は無効にしないでください。

### 秘密値を作る

リポジトリの外に 3 つのファイルを作ります。プロキシはファイルの内容をそのまま使うため、**末尾に改行を入れないでください。**

```sh
export SACTY_OIDC_SECRETS=/absolute/path/to/oidc-secrets
(
  umask 077
  mkdir -p "$SACTY_OIDC_SECRETS" && cd "$SACTY_OIDC_SECRETS" || exit
  openssl rand -hex 32 | tr -d '\n' > proxy-token
  openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n' > cookie-secret
  printf 'クライアントシークレット: '
  stty -echo; IFS= read -r value; stty echo; echo
  printf %s "$value" > client-secret
)
```

`proxy-token` は Sacty とプロキシが共有する証明です。ほかの 2 つはプロキシだけに渡します。

## イメージを選んで確かめる

公式の版をタグとダイジェストで固定しています。専用のビルドは不要です。

```text
quay.io/oauth2-proxy/oauth2-proxy:v7.15.6@sha256:c3415e8660af553f5e18f5d90db050614c02493c0ac6260ac59442f6d9b12048
```

別のレジストリを使う場合は、`SACTY_OIDC_PROXY_IMAGE` にイメージ全体を指定します。ホスト、ポート、パスも変えられます。`https://` は付けません。

```text
registry.example.org:5000/team/oauth2-proxy:v7.15.6
registry.example.org:5000/team/oauth2-proxy@sha256:64桁のダイジェスト
```

タグだけの指定では、後から中身が変わることがあります。運用ではダイジェストまで指定してください。複製するときは、複数 CPU 用の一覧ごと写すとダイジェストが変わりません。`docker pull` と `docker push` で写すと変わることがあります。

配置の前と、イメージか設定を変えた後に、次を実行します。**この章の検査は、ソースの配布物（`-source`）だけに入っています。** ソースのルートで実行してください。すぐ使える配布物の `examples/oidc/` を直した場合は、ソースにも同じ変更を加えてから確かめます。

```sh
sh scripts/oidc/test.sh
sh scripts/oidc/check.sh
```

`test.sh` は、配置例どうしの食い違いと、イメージの差し替えを調べます。`check.sh` は、取得済みのイメージを外部と通信できないコンテナで起動し、未ログインの拒否、ログインの開始、偽装したヘッダーと Cookie の除去、証明の付与を確かめます。発行元には接続しません。

### ログインから操作の記録までを試す

手元の Docker だけで、試験用の発行元 [Dex](https://dexidp.io/) と架空の 2 人を使い、ログイン後の動作を確かめます。秘密値は実行ごとに作り、コンテナと一緒に消します。足りないイメージがあれば名前を表示して止まるので、`docker pull` で取得してからやり直します。

```sh
make build
sh scripts/oidc/login/test.sh control
```

使い捨ての PostgreSQL と `bin/sacty-control` を起動し、次を順に確かめます。

1. 2 人がそれぞれ `sub` に基づく別の作成者になり、偽装したヘッダーと、プロキシを通らない接続では本人になれない。
2. 1 人目が依頼を登録し、同じブラウザで 2 人目に切り替える。1 人目が開いた画面からの送信は 412 で拒否され、何も登録されない。
3. 2 人目が同じ `Idempotency-Key` と同じ内容で登録しても、1 人目とは別の依頼になる。
4. 2 人目が、1 人目の依頼を補足付きで訂正する。作成者は 1 人目のまま、履歴には 2 人目が操作した人として残る。本文で別の人を名乗ると 400、1 人目が開いた画面からの送信は 412 で拒否され、偽装したヘッダーを付けても 2 人目の操作になる。
5. Sacty のコンテナを作り直した後も、2 人とも両方の依頼を取得でき、作成者と訂正の履歴が変わらない。同じ依頼を送り直しても増えない。続けて 2 人がそれぞれ自分の依頼を取り消すと、訂正の記録を残したまま、取り消した人が履歴に加わる。

作業用のイメージを用意しないため、依頼は担当の AI を呼ぶ前に止まり、人の操作を待ちます。成果の承認と公開、画面の操作、HTTPS の入口、実際の発行元は対象外です。`control` を省くと、ビルドと DB なしで 1 だけを確かめます（`npm ci --ignore-scripts` は必要です）。**実際の発行元では、配置した後に[ログインを確かめます](#ログインを確かめる)。**

### 別のイメージで試す

別名のイメージも同じ方法で試せます。表示されるイメージの ID で、公式版と同じ内容かを比べられます。

```sh
docker tag quay.io/oauth2-proxy/oauth2-proxy:v7.15.6@sha256:c3415e8660af553f5e18f5d90db050614c02493c0ac6260ac59442f6d9b12048 local/oidc-proxy:trial
export SACTY_OIDC_PROXY_IMAGE=local/oidc-proxy:trial
sh scripts/oidc/check.sh
sh scripts/oidc/login/test.sh control
unset SACTY_OIDC_PROXY_IMAGE
```

## Docker で配置する

[Compose の例](../examples/oidc/compose.yaml)は、プロキシを Sacty と同じネットワークに置き、ホストの `127.0.0.1:4180` だけに公開します。ここへ HTTPS の入口をつなぎます。

**このファイルだけでは起動しません。** 共有 DB、プロジェクトの登録、AI と GitHub の認証、作業コンテナの起動先を、別の Compose ファイルで後に重ねます。同じ Linux で作業まで行うなら、[ログインから成果まで動かす手順](oidc-docker.md)に沿って、用意済みの[追加分](../examples/oidc/manager.compose.yaml)を使ってください。以下は、自分で書いた追加分（例は `/absolute/path/to/site.compose.yaml`）を重ねる場合です。

```sh
export SACTY_IMAGE=registry.example.org/team/sacty-v2:1
export SACTY_SETTINGS_FILE=/absolute/path/to/sacty-v2.yaml
export SACTY_V2_PUBLIC_ORIGIN=https://factory.example.org
export SACTY_OIDC_ISSUER=https://idp.example.org
export SACTY_OIDC_CLIENT_ID=sacty
export SACTY_UID=$(id -u) SACTY_GID=$(id -g)
export COMPOSE_FILE=examples/oidc/compose.yaml:/absolute/path/to/site.compose.yaml
docker compose config --quiet
docker compose up -d
```

- `SACTY_UID` と `SACTY_GID` は、秘密値のファイルを所有する利用者に合わせます。省略時は `1000` です。
- 追加分は `sacty` だけに書き、`COMPOSE_FILE` の**後ろ**に並べます。[DB](#共有-db-を用意する) の接続文字列などの秘密は、値を書かずに、起動する人の環境変数から渡します。

  ```yaml
  services:
    sacty:
      environment:
        SACTY_DB_DSN: ${SACTY_DB_DSN:?set the connection string}
  ```

- ポートを変えるときは `SACTY_OIDC_PORT` を指定します。
- Sacty のコンテナだけが再起動すると、プロキシは元のネットワークを失います。つながらなくなったら `docker compose restart` で両方を再起動します。

## Kubernetes で配置する

**クラスタ上での動作は未検証です。** [同じ Pod に置く例](../examples/oidc/kubernetes.yaml)は雛形です。公開先、発行元、アプリの ID、Sacty のイメージを置き換えます。Sacty の設定ファイルは ConfigMap `sacty-config` の `sacty-v2.yaml` に、設定から参照する DB などの値は Secret `sacty-env` に用意します。

この雛形にあるのは、ログインと統括までです。作業コンテナを起動するには、[Cloud Run の例](cloud.md)のように Kubernetes 用の Manager を同居させ、[権限と通信制限](runtime.md#kubernetes-の準備)を用意します。

次のコマンドは、すぐ使える配布物とソースのどちらのルートでも実行できます。

```sh
kubectl -n sacty create configmap sacty-config \
  --from-file=sacty-v2.yaml=/absolute/path/to/sacty-v2.yaml
kubectl -n sacty create configmap sacty-oidc-config \
  --from-file=examples/oidc/oauth2-proxy.cfg --from-file=examples/oidc/alpha.yaml
kubectl -n sacty create secret generic sacty-oidc \
  --from-file="$SACTY_OIDC_SECRETS/proxy-token" \
  --from-file="$SACTY_OIDC_SECRETS/client-secret" \
  --from-file="$SACTY_OIDC_SECRETS/cookie-secret"
sh scripts/oidc/render.sh examples/oidc/kubernetes.yaml | kubectl -n sacty apply --dry-run=server -f -
sh scripts/oidc/render.sh examples/oidc/kubernetes.yaml | kubectl -n sacty apply -f -
```

`render.sh` は `SACTY_OIDC_PROXY_IMAGE` があれば、プロキシのイメージだけを置き換えて表示します。タグもダイジェストもない指定や、改行や空白を含む指定は、何も出力せずに拒否します。

Sacty は、リンクになっている設定ファイルを読みません。ConfigMap をディレクトリとしてマウントすると中のファイルがリンクになるため、例では `subPath` で設定ファイルだけをマウントしています。ConfigMap か Secret を変えたら、`kubectl -n sacty rollout restart deployment/sacty` で Pod を作り直します。

既存の Pod に加えるときは、`oidc-proxy` のコンテナ、`oidc-` で始まるボリューム、`fsGroup`、Sacty 側の環境変数とマウントを写し、Service の転送先を `4180` に変えます。

## Cloud Run に加える

**Google Cloud 上での動作は未検証です。** [Cloud Run の設定例](cloud.md)に、[追加する部分](../examples/oidc/cloud-run.yaml)を挿入します。

1. `quay.io` から直接は取得できないため、[Artifact Registry のリモートリポジトリ](https://docs.cloud.google.com/artifact-registry/docs/repositories/remote-overview)などに同じイメージを用意し、`SACTY_OIDC_PROXY_IMAGE` に指定します。
2. 設定の 2 ファイルと秘密値の 3 ファイルを、例にある名前で 1 つずつ Secret Manager に登録し、サービスの実行 ID に読み取りだけを許可します。
3. `sh scripts/oidc/render.sh examples/oidc/cloud-run.yaml` の出力に沿って、統括の公開ポートと接続トークンを外し、プロキシとボリュームを加えます。
4. 証明のファイルは、Sacty の実行ユーザーが読めて、所有者とグループ以外が読めない必要があります。満たさなければ、Sacty は `SACTY_PROXY_TOKEN_FILE` のエラーで起動しません。権限を広げず、反映前に検証用のサービスで確かめてください。

## ログインを確かめる

1. 公開先を開いてログインし、同じブラウザで `/api/me` を開きます。`source` が `oidc` で、`id`、`name`、`source` 以外の項目がないことを確かめます。
2. `id` が、発行元の管理画面などで確かめた自分の `sub` から作られていることを確かめます。次の結果と一致すれば、メールアドレスやログイン名ではなく `sub` が届いています。

   ```sh
   subject='発行元で確かめた sub'
   printf '{"issuer":"%s","subject":"%s"}' "$SACTY_OIDC_ISSUER" "$subject" | openssl dgst -sha256
   ```

3. 別の利用者では `id` が変わり、同じ人の表示名を変えても `id` が変わらないことを確かめます。
4. ログインせずに `X-Sacty-Subject` を付けて `/api/me` を呼び、401 になることを確かめます。
5. 1 人が登録した確認用の依頼を、別の人が取り消します。画面の「履歴」で、取り消した人が「操作した人」に表示され、作成者が変わらないことを確かめます。Sacty を再起動した後も同じ表示になることを確かめます。

作成者と操作した人は[発行元と `sub` の組](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability)で見分けます。発行元の URL を変えたり、アプリごとに `sub` を変える発行元でアプリを登録し直したりすると、同じ人でも別の人として扱います。

## 運用する

- **利用の停止**: 発行元で止めても、ログイン済みの人は最長 8 時間使えます。すぐに止めるには `cookie-secret` を作り直し、プロキシを再起動します。全員がログインし直します。
- **利用者の切り替え**: `/oauth2/sign_out` でプロキシからログアウトします。発行元のログインは残るため、別の人に替わるときは発行元からもログアウトします。切り替える前に開いた画面からの操作は、前の人の依頼を取り違えないように拒否します。「ログインを確認してください」と出たら、画面を再読み込みしてください。前の人の[書きかけの入力は消えます](guide.md#送信できなかったとき)。API では、`If-Sacty-Actor` ヘッダーに `/api/me` の `id` を付けると、同じ照合ができます。
- **証明の交換**: Sacty もプロキシも起動時に 1 回だけ読みます。`proxy-token` を替えたら、両方を再起動します。
- **ログ**: プロキシの認証ログには `sub` と表示名が残ります。閲覧できる人を絞ってください。
- **管理用の操作**: ログインだけでは許可されません。[管理用の認証](settings.md#管理用の認証を用意する)が別に必要です。
- **遠隔 CLI**: 接続トークンを使うため、この入口からは操作できません。

| 症状 | 確かめること |
|---|---|
| プロキシが起動しない | 発行元に接続できるか、`SACTY_OIDC_ISSUER` が発行元の `issuer` と同じか、秘密値のファイルを読めるか |
| Sacty が「共有 DB を指定してください」と表示して止まる | 設定の `database` に PostgreSQL か MySQL を指定したか |
| Sacty が「設定ファイル … を読み取れません」と表示して止まる | 設定ファイルがリンクになっていないか。Kubernetes では `subPath` でマウントしたか |
| ログイン後に 502 | Sacty が起動しているか、`proxy-token` の末尾に改行がないか |
| 「設定された接続先から」と表示される | 入口が `Host` を変えていないか、`SACTY_V2_PUBLIC_ORIGIN` が画面の URL と同じか |
| 「認証の入口から」と表示される | 両方が同じ `proxy-token` を読んでいるか、交換後に両方を再起動したか |
| 「利用者を確認できません」と表示される | `sub` が 255 文字以内の ASCII か、表示名が 200 文字以内か |

設定項目の詳細は[公式の説明](https://oauth2-proxy.github.io/oauth2-proxy/configuration/alpha-config/)にあります。
