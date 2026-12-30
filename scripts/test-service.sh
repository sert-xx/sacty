#!/bin/sh
# Rehearse the shared deployment in a dedicated kind cluster: the control
# process with its console, the manager and the database run in one Pod, the
# workers in a namespace of their own. A loopback client stands in for a trusted
# TLS terminator. No cloud resources, personal credentials, external model calls
# or repository access are used. With SACTY_TEST_SERVICE=1, test-kubernetes.sh
# prepares the cluster, runs this in it and deletes it. For a cluster that has
# the images already:
#
#   KUBECONFIG=/PATH/TO/FILE SACTY_TEST_KUBE_CONTEXT=kind-sacty-NAME sh scripts/test-service.sh
set -eu
umask 077
cd "$(dirname "$0")/.."

fail() {
  echo "service: $1" >&2
  exit 1
}

context=${SACTY_TEST_KUBE_CONTEXT:-}
case "$context" in
  kind-sacty-?*) ;;
  *) fail 'SACTY_TEST_KUBE_CONTEXT に、試験専用のクラスタ kind-sacty-* を指定してください' ;;
esac
# Never the default file of the caller, which can name other clusters. It is
# refused under every path.
case "${KUBECONFIG:-}" in
  '' | *:* | [!/]*) fail 'KUBECONFIG に、試験専用のクラスタの接続設定を 1 つ、絶対パスで指定してください' ;;
esac
[ -f "$KUBECONFIG" ] || fail 'KUBECONFIG のファイルがありません'
# shellcheck disable=SC3013
[ ! "$KUBECONFIG" -ef "$HOME/.kube/config" ] || fail 'KUBECONFIG に既定の接続設定は使えません'
for tool in kind kubectl curl jq git openssl; do
  command -v "$tool" >/dev/null || fail "$tool が必要です"
done
cluster() { kubectl --context "$context" "$@"; }
kind get clusters 2>/dev/null | grep -Fxq "${context#kind-}" || fail "kind のクラスタ ${context#kind-} がありません"
case "$(cluster config view --minify -o 'jsonpath={.clusters[0].cluster.server}')" in
  https://127.0.0.1:*) ;;
  *) fail '接続先が手元のクラスタではありません' ;;
esac
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES

trial=$(mktemp -d /tmp/sacty-service.XXXXXXXX)
suffix=$(openssl rand -hex 5)
control=sacty-ctl-$suffix
workers=sacty-workers-$suffix
owned=""
pid=""
cleanup() {
  status=$?
  trap '' HUP INT TERM
  set +e
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
  fi
  for ns in $owned; do cluster delete namespace "$ns" --wait=false || status=1; done
  rm -rf -- "$trial"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

for ns in "$workers" "$control"; do
  cluster create namespace "$ns"
  owned="$ns $owned"
done
cluster -n "$workers" create -f examples/kubernetes/controller-role.yaml
cluster -n "$control" create serviceaccount manager
cluster -n "$workers" create rolebinding manager --role=sacty-v2-controller --serviceaccount="$control:manager"
cluster -n "$control" create -f - <<YAML
apiVersion: v1
kind: ConfigMap
metadata: {name: setup}
data:
  kube.yaml: |
    apiVersion: v1
    kind: Config
    clusters:
    - name: trial
      cluster: {server: https://kubernetes.default.svc, certificate-authority: /var/run/identity/ca.crt}
    users:
    - name: manager
      user: {tokenFile: /var/run/identity/token}
    contexts:
    - name: isolated
      context: {user: manager, cluster: trial}
  sacty-v2.yaml: |
    version: 1
    database: {driver: postgres, dsn: 'env:SACTY_TEST_DSN'}
    defaults:
      context: stock
      backend: manager
      concurrency: 3
      timeout_seconds: 120
    projects:
      stock:
        path: /tmp/stock
        branch: main
        discovery: true
        checks: [[node, --test]]
        backends: [manager]
        allowed_paths: [src/stock.mjs]
    contexts: {stock: {}}
    providers:
      codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_KEY'}}
      claude: {auth: {mode: api-key, secret: 'env:SACTY_TEST_KEY'}}
    backends:
      manager: {kind: manager, workspace: task, image: 'sacty-v2-demo:dev', base_url: 'http://127.0.0.1:4782'}
      cluster: {kind: kubernetes, workspace: task, image: 'sacty-v2-demo:dev', kube_context: isolated, namespace: $workers}
---
apiVersion: v1
kind: Pod
metadata: {name: service}
spec:
  serviceAccountName: manager
  automountServiceAccountToken: false
  volumes:
    - name: setup
      configMap: {name: setup}
    - name: identity
      projected:
        sources:
          - serviceAccountToken: {path: token}
          - configMap: {name: kube-root-ca.crt, items: [{key: ca.crt, path: ca.crt}]}
  initContainers:
    - name: database
      image: postgres:17
      imagePullPolicy: Never
      restartPolicy: Always
      args: ["-c","listen_addresses=127.0.0.1"]
      env: [{name: POSTGRES_PASSWORD, value: synthetic-loopback-only}]
      startupProbe:
        exec: {command: [pg_isready, -U, postgres, -h, 127.0.0.1]}
        periodSeconds: 1
        failureThreshold: 90
  containers:
    - name: manager
      image: sacty-v2-service-test:dev
      imagePullPolicy: Never
      command: [/usr/bin/tini, --, /usr/local/bin/sacty-manager]
      args: [-config, /setup/sacty-v2.yaml, -backend, cluster, -health-port, '4783']
      startupProbe:
        httpGet: {port: 4783, path: /readyz}
        timeoutSeconds: 1
        periodSeconds: 2
        failureThreshold: 30
      env: [{name: KUBECONFIG, value: /setup/kube.yaml}]
      volumeMounts:
        - {name: setup, mountPath: /setup/sacty-v2.yaml, subPath: sacty-v2.yaml, readOnly: true}
        - {name: setup, mountPath: /setup/kube.yaml, subPath: kube.yaml, readOnly: true}
        - {name: identity, mountPath: /var/run/identity, readOnly: true}
    - name: controller
      image: sacty-v2-service-test:dev
      imagePullPolicy: Never
      command: [/usr/bin/tini, --, /usr/local/bin/sacty-control]
      args: [-config, /setup/sacty-v2.yaml, serve, -listen, '0.0.0.0:8080', -public-origin, 'https://trial.invalid', -token-ref, 'env:SACTY_TEST_ACCESS']
      env:
        - {name: SACTY_TEST_DSN, value: 'postgres://postgres:synthetic-loopback-only@127.0.0.1:5432/postgres?sslmode=disable'}
        - {name: SACTY_TEST_KEY, value: synthetic-offline-demo-value}
        - {name: SACTY_TEST_ACCESS, value: synthetic-offline-service-test-token}
      volumeMounts: [{name: setup, mountPath: /setup/sacty-v2.yaml, subPath: sacty-v2.yaml, readOnly: true}]
      readinessProbe:
        httpGet: {port: 8080, path: /readyz}
        timeoutSeconds: 1
        periodSeconds: 1
YAML
if ! cluster -n "$control" wait --timeout=120s --for=condition=Ready pod/service; then
  for name in controller manager; do cluster -n "$control" logs service -c "$name" --tail=5 >&2 || :; done
  fail 'サービスが起動しません'
fi

# Only the manager can reach the cluster.
cluster -n "$control" exec service -c controller -- test ! -e /var/run/identity/token ||
  fail '統括にクラスタの認証が渡っています'
cluster -n "$control" exec service -c manager -- kubectl --context isolated -n "$workers" get pods

cluster -n "$control" port-forward --address 127.0.0.1 pod/service :8080 >"$trial/forward" 2>&1 &
pid=$!
n=0
until grep -q 'Forwarding from ' "$trial/forward"; do
  kill -0 "$pid" 2>/dev/null || fail '試験用の接続を開けません'
  n=$((n + 1))
  [ "$n" -le 100 ] || fail '試験用の接続が開きません'
  sleep 0.1
done
site=http://$(awk '/^Forwarding from 127/ {print $3;exit}' "$trial/forward")
url=$site/api

# Neither a proxy nor the curl settings of the caller may take part.
request() { curl -q -gsS --noproxy '*' --max-time 90 "$@"; }
visit() { request -f -H 'Host: trial.invalid' "$@"; }
api() { visit -H 'Origin: https://trial.invalid' -H 'X-Kouba-Token: synthetic-offline-service-test-token' "$@"; }
expect() {
  code=$1
  shift
  actual=$(request -o /dev/null -w '%{http_code}' "$@")
  [ "$actual" = "$code" ] || fail "応答が $code ではなく $actual です"
}
expect 401 -H 'Host: trial.invalid' "$url/catalog"
expect 403 -H 'X-Forwarded-Host: trial.invalid' "$url/catalog"
expect 403 -H 'Host: trial.invalid' -H 'Origin: https://other.invalid' \
  -H 'X-Kouba-Token: synthetic-offline-service-test-token' "$url/catalog"

# The console loads before a person enters the token in it. Its policy allows
# only scripts from files, so every one of them has to be served.
visit "$site/" >"$trial/page"
scripts=$(grep -Eo 'src="/_next/[^"]+\.js"' "$trial/page" | cut -d '"' -f 2 | sort -u)
[ -n "$scripts" ] || fail '画面にスクリプトがありません'
for path in $scripts; do visit -o /dev/null "$site$path" || fail "画面のファイル $path を取得できません"; done

api "$url/tasks" -H 'Content-Type: application/json' -H 'Idempotency-Key: shared-pod' \
  -d '{"project":"stock","mode":"quick","title":"出庫後の在庫を表示する","criteria":["在庫不足時は0を表示"]}' >"$trial/created"
id=$(jq -er .id "$trial/created")
n=0
while :; do
  api "$url/tasks/$id" >"$trial/result"
  state=$(jq -er .task.state "$trial/result")
  case "$state" in
    ready) break ;;
    queued | running | cleaning) ;;
    *)
      jq '.task|{state,stage,problem,runs}' "$trial/result" >&2
      fail '依頼が途中で止まりました'
      ;;
  esac
  n=$((n + 1))
  [ "$n" -lt 180 ] || fail "依頼が $state のまま終わりません"
  sleep 1
done
jq -e '.task.runs==6 and .task.candidate.digest==.task.checked and .judgment.verdict=="pass" and
  .task.created_by.source=="service"' "$trial/result" >/dev/null || fail '依頼の結果が不正です'

# Another program knows the task only from the shared database.
sacty() { cluster -n "$control" exec -i service -c controller -- sacty-v2 "$@"; }
sacty -config /setup/sacty-v2.yaml -json show "$id" </dev/null >"$trial/shown"
jq -e --slurpfile result "$trial/result" \
  '.task.state=="ready" and .task.revision==$result[0].task.revision' "$trial/shown" >/dev/null ||
  fail 'CLI が共有 DB から同じ依頼を読めません'

for name in controller manager; do cluster -n "$control" logs service -c "$name" >"$trial/log-$name"; done
if grep -Fq 'synthetic-' "$trial/result" "$trial/shown" "$trial/log-controller" "$trial/log-manager"; then
  fail '依頼の記録かログに認証情報が含まれます'
fi

mkdir "$trial/stock"
cp -R examples/stock/src "$trial/stock/"
api "$url/tasks/$id/patch?digest=$(jq -r .task.checked "$trial/result")" >"$trial/patch"
git -C "$trial/stock" apply --check - <"$trial/patch" || fail 'パッチを元のソースに適用できません'
[ -z "$(cluster -n "$workers" get pods -o name)" ] || fail '作業用の Pod が残っています'

# The template for the cloud has to be valid for the programs of this image.
cluster -n "$control" exec -i service -c controller -- \
  sh -euc 'cat >/tmp/cloud.yaml; exec sacty-v2 -config /tmp/cloud.yaml check' <examples/cloud/sacty-v2.yaml
echo 'Trusted ingress → sacty-control → loopback sacty-manager → isolated worker → patch OK'
