#!/bin/sh
# Run the same public, black-box checks against two independent programs.
# All data is synthetic, and the workers have no network.
set -eu
umask 077
cd "$(dirname "$0")/.."
image=sacty-v2-demo:dev

if [ ! -x bin/sacty-manager ]; then
  echo '先に make demo-setup を実行してください。' >&2
  exit 1
fi
if [ -L .local ]; then
  echo '試験の保存先 .local にはリンクを使えません。' >&2
  exit 1
fi
# The only use of the caller's Docker settings. A remote host is refused.
endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || :)
case "$endpoint" in
  unix:///*) ;;
  *)
    echo 'この試験は手元の Docker だけを使います。Docker の接続先を確認してください。' >&2
    exit 1
    ;;
esac

mkdir -p .local
# Short, because the absolute path of a socket is limited to 103 bytes.
dir=$(mktemp -d "$PWD/.local/mt.XXXXXX")
trap 'rm -rf "$dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$dir/home" "$dir/tmp"

# No setting, login or proxy of the caller may take part.
isolated() {
  env -i PATH="$PATH" HOME="$dir/home" TMPDIR="$dir/tmp" LC_ALL=C \
    DOCKER_HOST="$endpoint" DOCKER_CONFIG="$dir/home" "$@"
}
if ! isolated docker image inspect "$image" >/dev/null 2>&1; then
  echo "デモ用のイメージ $image を確認できません。Docker の起動と make demo-image を確認してください。" >&2
  exit 1
fi

# The settings require a project and a provider. The manager uses neither here.
cat >"$dir/manager.yaml" <<EOF
version: 1
defaults: { backend: manager }
projects:
  example: { path: ./absent, checks: [[node, --test]] }
providers:
  codex:
    auth: { mode: api-key, secret: "env:SACTY_CONTRACT_UNUSED" }
backends:
  local: { kind: docker, workspace: task, image: "$image", network: none }
  manager: { kind: manager, workspace: task, image: "$image", socket: ./api.sock }
EOF

check() {
  echo "== $1"
  shift
  isolated node --import tsx scripts/contract/manager.ts \
    --socket "$dir/api.sock" --image "$image" --docker -- "$@"
}
check '標準の Manager' bin/sacty-manager -config "$dir/manager.yaml" -backend local
check '独立した実装' node examples/manager/local.mjs "$dir/api.sock" "$image"
