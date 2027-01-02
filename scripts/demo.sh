#!/bin/sh
# Exercise the real controller only against a dedicated synthetic repository.
set -eu
umask 077
cd "$(dirname "$0")/.."
repo=.local/demo/stock
if [ ! -x bin/sacty-v2 ]; then
  echo '先に make demo-setup を実行してください。' >&2
  exit 1
fi
for name in .local .local/demo .local/demo/home "$repo" "$repo/.git"; do
  if [ -L "$name" ]; then
    echo "デモの保存先にはリンクを使えません。$name" >&2
    exit 1
  fi
done

# No service, journal, project or account of the caller may take part. Clear the
# whole prefix to cover variables that the CLI adds later. awk prints only names.
for name in $(awk 'BEGIN { for (k in ENVIRON) if (k ~ /^SACTY_[A-Za-z0-9_]*$/) print k }'); do
  unset "$name"
done
unset GITHUB_TOKEN KUBECONFIG KUBERLR_KUBECTL_VERSION CLOUDSDK_CONFIG AWS_PROFILE AWS_REGION GOOGLE_APPLICATION_CREDENTIALS
unset OP_ACCOUNT OP_SERVICE_ACCOUNT_TOKEN XDG_CONFIG_HOME HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy
# Docker keeps its own settings although HOME is replaced.
export DOCKER_CONFIG="${DOCKER_CONFIG:-${HOME:-}/.docker}"
mkdir -p .local/demo/home
export HOME="$PWD/.local/demo/home" GH_CONFIG_DIR="$PWD/.local/demo/home" GH_TOKEN=synthetic-offline-demo-value
# A remote Docker host or context is another environment too.
case "$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || :)" in
  unix:///*) ;;
  *)
    echo 'デモは手元の Docker だけを使います。Docker の導入と、DOCKER_HOST やコンテキストの接続先を確認してください。' >&2
    exit 1
    ;;
esac

# Keep setup local even if the caller has an active Git worktree environment.
(
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_COUNT=0
  if [ ! -e "$repo" ]; then
    mkdir -p .local/demo
    mkdir "$repo"
    mkdir "$repo/src" "$repo/test"
    cp examples/stock/README.md "$repo/"
    cp examples/stock/src/stock.mjs "$repo/src/"
    cp examples/stock/test/stock.test.mjs "$repo/test/"
    git -C "$repo" init -q --template= -b feat/issue-1-demo
    git -C "$repo" add -- README.md src/stock.mjs test/stock.test.mjs
    git -C "$repo" -c user.name='Sacty Demo' -c user.email=demo@example.invalid \
      -c core.hooksPath=/dev/null -c commit.gpgSign=false commit -qm 'test: 出庫後の残数の合成サンプル' \
      -m 'Co-authored-by: Codex <codex@openai.com>'
    git -C "$repo" branch main HEAD
  fi
  if [ ! -d "$repo/.git" ] || ! git -C "$repo" rev-parse --verify --quiet refs/heads/main >/dev/null; then
    echo "デモ専用の $repo が既に存在し、基準を確認できません。上書きせず停止します。" >&2
    exit 1
  fi
)
export DEMO_API_KEY=synthetic-offline-demo-value

# The only command a first start needs. The image comes from the files of this
# directory. It is built again only if they differ, so a restart works offline.
if [ "${1:-}" = start ]; then
  shift
  if ! node -e 'const [a, b, c] = process.versions.node.split(".").map(Number); process.exit(a > 26 || (a === 26 && (b > 15 || (b === 15 && c >= 1))) ? 0 : 1)' 2>/dev/null; then
    echo 'Node.js 26.15.1 以降が必要です。node --version で確認してください。' >&2
    exit 1
  fi
  if ! arch=$(docker version --format '{{.Server.Arch}}' 2>/dev/null); then
    echo 'Docker に接続できません。Docker を起動してから、もう一度実行してください。' >&2
    exit 1
  fi
  made=$(cat docker/Dockerfile docker/demo-cli.mjs docker/sacty-runtime docker/sacty-github bin/sacty-runtime | cksum | tr ' ' -)-$arch
  if [ "$(docker image inspect --format '{{index .Config.Labels "sacty.demo"}}' sacty-v2-demo:dev 2>/dev/null || :)" != "$made" ]; then
    echo 'デモ用の作業イメージを準備します。初回は Node.js のベースイメージを取得します。'
    docker build --platform "linux/$arch" --target demo --label "sacty.demo=$made" -t sacty-v2-demo:dev -f docker/Dockerfile .
  fi
  echo '表示された URL をブラウザーで開いてください。Ctrl+C で止まり、同じコマンドで続きから再開します。'
  set -- serve -listen "127.0.0.1:${DEMO_PORT:-4780}" "$@"
fi
if [ "$#" = 0 ]; then set -- serve; fi
exec bin/sacty-v2 -config examples/sacty-v2.demo.yaml -state .local/demo/sacty-v2 "$@"
