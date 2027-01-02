# Cloud Run サービスから GKE に依頼を送る

**Google Cloud 上での動作は未検証です。** [設定例](../examples/cloud/service.yaml) は運用者向けの雛形です。課金を伴う作成やデプロイは自動で行いません。

```text
認証付き HTTPS 入口 → 統括と画面 :8080 → 同居 Manager 127.0.0.1:4782 → GKE の専用名前空間
                      sacty-control      sacty-manager
                         │                   └ 起動確認 GET /readyz :4783
                         └ Cloud SQL
```

統括、Manager、CLI の `sacty-v2` は同じサービスイメージに入っています。画面のファイルも同梱し、その場所を環境変数 `SACTY_V2_WEB_ROOT` に設定済みです。

## 環境を用意する

[運用設定](settings.md)は YAML ファイルにして Git で管理し、統括と Manager で同じ版を使います。変更したら、イメージを作り直して両方を更新します。アプリケーションへの依存の追加は事前にビルドし、[作業環境](environments.md)をダイジェストで登録します。規約は [Git](context.md) から取得します。コンテナのホームディレクトリへの書き込みに依存しません。

1. [プロジェクト設定](../examples/cloud/sacty-v2.yaml) のリポジトリ、対象範囲、検証方法、AI の接続先、ワーカーのイメージを実環境に合わせます。サービスとワーカーはそれぞれダイジェストで固定し、Manager とその実行先に同じワーカーを指定します。設定は秘密を含めずイメージに収録します。
2. GKE に他の業務と共有しない名前空間を作り、[実行用 Role](../examples/kubernetes/controller-role.yaml) を専用のサービスアカウントにバインドします。Pod 作成権限は強い権限です。管理用の Secret や他の管理アカウントを同じ名前空間に置かず、ワーカーから管理ネットワークとメタデータへのアクセスを制限します。この構成では AI と検証が同じ Pod を使うため、[検証 Pod 用の NetworkPolicy](runtime.md#kubernetes-の準備) は効きません。`sacty-v2/stage: workspace` の Pod を対象に、AI と GitHub への通信を残したポリシーを用意してください。
3. [GKE への接続](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/cluster-access-for-kubectl)には到達可能な API サーバーと信頼する CA、コンテキスト名 `sacty-gke`、`gke-gcloud-auth-plugin --use_application_default_credentials` を使う設定を用意します。固定鍵は不要です。プライベートなエンドポイントでは VPC 経路も用意します。Manager だけに接続設定をマウントしますが、[Cloud Run の実行 ID](https://docs.cloud.google.com/run/docs/securing/service-identity) はサービス内で共有されます。両コンテナは同じ信頼境界です。
4. [Cloud SQL for PostgreSQL](https://docs.cloud.google.com/sql/docs/postgres/connect-run) または [MySQL](https://docs.cloud.google.com/sql/docs/mysql/connect-run) と空の専用 DB を用意します。初回の起動で表を作るため、DB の接続ユーザーにはその DB での表の作成と読み書きを許可します。ほかの表がある DB では起動しません。実行 ID に必要な Cloud SQL 接続権限と、使用する Secret の読み取り権限だけを与えます。インスタンス接続名、プロジェクト、実行 ID、ドメインと Secret の名前と版を雛形で置換します。

| Secret の用途 | 用意する値 |
|---|---|
| `sacty-database` | PostgreSQL は `host=/cloudsql/PROJECT:REGION:INSTANCE dbname=sacty user=USER password=PASSWORD sslmode=disable`。MySQL は `USER:PASSWORD@unix(/cloudsql/PROJECT:REGION:INSTANCE)/sacty?charset=utf8mb4` で `driver: mysql` に変更。これらは組み込みプロキシへの Unix ソケット専用 |
| `sacty-access` と `sacty-ai` | 運用者専用の十分にランダムな接続トークンと、選んだ AI 認証。別々に管理 |
| `sacty-gke-config` | 上記の GKE 接続設定 |
| `sacty-gh-read` と `sacty-gh-runtime` | `gh` 用の `hosts.yml`。対象リポジトリに限定した GitHub App 等の短命トークンを、運用者側で期限前に更新。[Secret のボリューム](https://docs.cloud.google.com/run/docs/configuring/services/secrets) の `latest` から読みます。統括には Issue とリポジトリの読み取り、実行側には取得に必要な読み取りを許可 |

## 手元の kind で確かめる

統括、画面、Manager、共有 DB、専用の名前空間で動くワーカーの組み合わせは、使い捨ての [kind](https://kind.sigs.k8s.io/) クラスタで試せます。必要なのは Node.js 26.15.1 以上と npm、Docker 28 以上、kind、kubectl 1.31 以上、curl、jq、Git、OpenSSL です。ソースの一式で実行します。すぐ使える配布物には、この試験のスクリプトがありません。AI は合成の応答に置き換え、クラウドと実際の認証は使いません。

```sh
make demo-setup contract-image service-test-image
docker pull postgres:17
SACTY_TEST_CLI=1 SACTY_TEST_SERVICE=1 sh scripts/test-kubernetes.sh
```

スクリプトは専用のクラスタ `sacty-*` を作り、試験が失敗した場合も最後に削除します。接続設定は `.local` の一時ファイルだけに書き、既定の kubeconfig は使いません。イメージは Docker サーバーの CPU 向けだけを `docker image save --platform` で書き出し、`kind load image-archive` で読み込みます。`kind load docker-image` は、手元にない CPU 向けの内容も求めて失敗することがあります。

最初に、Pod の権限の制限と再接続、Pod 内での AI の CLI の起動、Manager の API を確かめます。続けて、認証と接続元の検査、画面の配信、依頼の受付から検証済みパッチの取得まで、`sacty-v2` からの共有 DB の参照、ワーカーの回収を確かめます。AI の CLI の試験を省く場合は、`contract-image` と `SACTY_TEST_CLI=1` を外します。HTTPS の入口、Cloud SQL、GKE の認証と通信制限は含みません。

## 起動と検収

```sh
make ARCH=amd64 service-image
docker build --platform linux/amd64 -t sacty-v2-team:trial examples/cloud
docker run --rm --platform linux/amd64 --network none sacty-v2-team:trial -config /etc/sacty-v2.yaml check
```

イメージを管理下のレジストリに配置し、[Cloud Run サービスの定義](https://docs.cloud.google.com/run/docs/reference/yaml/v1)を確認して反映します。[起動順](https://docs.cloud.google.com/run/docs/configuring/services/containers)は Manager、統括の順。Manager の起動確認には専用の `4783` を使い、操作ポートは公開しません。統括は DB に接続してから `8080` を開くため、Cloud Run が既定で行うポートの確認で足ります。待機中も処理を進めるため、[インスタンス単位の課金](https://docs.cloud.google.com/run/docs/configuring/billing-settings) と最小 1 台が前提です。常時費用が発生します。

- 入口で利用者を認証し、元の Host を維持します。外部に公開するのは HTTPS のサービスだけです。画面の **接続トークン** の欄に入力します。API では `X-Kouba-Token` に設定します。画面から Git の規約を変更する場合だけ、統括に[管理用の認証](settings.md#管理用の認証を用意する)を追加します。認証なし、異なる Host、他サイトの Origin のいずれでも、API から依頼や設定を読めないことを確認します。認証なしで開けるのは、画面の静的ファイルと、状態だけを返す `/readyz` です。
- テスト依頼を 1 件送信し、実行中に統括を交代させます。新旧の版が同じ実行先を参照し、同一試行から再開し、質問、回答、差分、履歴が残ることを確認します。トークン更新後も次の取得が成功することを確認します。
- 公開は初期状態で無効です。この間、GitHub を対象にした開発は、合格しても PR を作れずに `ready` で理由を示し、成果はパッチで受け取ります。許可された検証先だけで Manager に `-publish` を追加し、実行側に Contents と Pull requests の書き込み権限を付与します。雛形の公開先は、設定の `projects` に書いたリポジトリとブランチです。Git の URL で登録したプロジェクトを使うなら、統括と Manager の両方のコンテナに同じ `SACTY_PROJECTS_JSON` を渡し、[公開先の条件](git-project.md#manager-から-pr-を作る)を確かめます。**加えた後は、合格した差分から[自動で PR を作ります](settings.md#pr-を作る先と止め方)。** 検証済みの差分と PR を照合し、応答消失時の再送で二重作成されないことを確認します。
- 問題があれば同じ DB と設定に接続できる前の版に戻します。進行中の依頼がある間は、その版が指定したワーカーを取得可能な状態に保ちます。
