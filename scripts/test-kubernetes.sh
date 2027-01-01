#!/bin/sh
# Create a kind cluster for this run, test real Pods in it and delete it again.
# By default kind changes the kubeconfig of the user. Here only a file of this
# run is used. All data is synthetic, and no image is pulled. Set
# SACTY_TEST_CLI=1 to include the CLIs, and SACTY_TEST_SERVICE=1 to include the
# shared deployment of test-service.sh. See docs/cloud.md for the images.
set -eu
umask 077
cd "$(dirname "$0")/.."
image=sacty-v2-demo:dev
programs='docker kind kubectl'
set -- "$image"
if [ "${SACTY_TEST_CLI:-}" = 1 ]; then set -- "$@" sacty-v2-contract:dev; fi
if [ "${SACTY_TEST_SERVICE:-}" = 1 ]; then
  set -- "$@" sacty-v2-service-test:dev postgres:17
  programs="$programs curl jq git openssl"
fi

for program in $programs; do
  if ! command -v "$program" >/dev/null; then
    echo "$program が見つかりません。" >&2
    exit 1
  fi
done
for required in "$@"; do
  if ! docker image inspect "$required" >/dev/null 2>&1; then
    echo "イメージ $required を確認できません。Docker の起動とイメージの準備を確認してください。" >&2
    exit 1
  fi
done
if [ ! -x bin/sacty-manager ]; then
  echo '先に make demo-setup を実行してください。' >&2
  exit 1
fi
if [ -L .local ]; then
  echo '試験の保存先 .local にはリンクを使えません。' >&2
  exit 1
fi

mkdir -p .local
dir=$(mktemp -d "$PWD/.local/kt.XXXXXX")
manager=""
cluster=sacty-$(date +%s)-$$
context=kind-$cluster
export KUBECONFIG="$dir/kubeconfig"
cleanup() {
  kind delete cluster --name "$cluster" --kubeconfig "$KUBECONFIG" ||
    echo "kind のクラスタ $cluster の削除を確認できません。残っていれば削除してください。" >&2
  rm -rf "$dir" ${manager:+"$manager"}
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The node runs on the Docker server, so it needs the images for that CPU only.
# "kind load docker-image" fails for an index that names further platforms,
# because a pull does not store their content.
arch=$(docker version --format '{{.Server.Arch}}')
docker image save --platform "linux/$arch" -o "$dir/images.tar" "$@"
kind create cluster --name "$cluster" --kubeconfig "$KUBECONFIG" --wait 120s
kind load image-archive "$dir/images.tar" --name "$cluster"
rm -f "$dir/images.tar"

SACTY_TEST_KUBE_CONTEXT="$context" \
  sh scripts/selected-tests.sh SACTY_TEST_KUBE_CONTEXT packages/execution/tests

# The public checks of the Manager, here with Pods instead of local containers.
namespace=sacty-v2-manager-test
kubectl --context "$context" create namespace "$namespace"
kubectl --context "$context" --namespace "$namespace" \
  wait --for=create serviceaccount/default --timeout=60s
# Not in .local, which can be deep. The absolute path of a socket is limited to
# 103 bytes. The large images stay out of /tmp, which can be in memory.
manager=$(mktemp -d /tmp/sacty-manager.XXXXXXXX)
# The settings require a project and a provider. The manager uses neither here.
cat >"$manager/manager.yaml" <<EOF
version: 1
defaults: { backend: manager }
projects:
  example: { path: ./absent, checks: [[node, --test]] }
providers:
  codex:
    auth: { mode: api-key, secret: "env:SACTY_CONTRACT_UNUSED" }
backends:
  cluster: { kind: kubernetes, workspace: task, image: "$image", kube_context: "$context", namespace: "$namespace" }
  manager: { kind: manager, workspace: task, image: "$image", socket: ./api.sock }
EOF
node --import tsx scripts/contract/manager.ts --socket "$manager/api.sock" --image "$image" \
  -- bin/sacty-manager -config "$manager/manager.yaml" -backend cluster

if [ "${SACTY_TEST_SERVICE:-}" = 1 ]; then
  SACTY_TEST_KUBE_CONTEXT="$context" sh scripts/test-service.sh
fi
