#!/bin/sh
# Carry one request through outages of both providers. The controller, the
# journal, the containers and both CLIs are real. The model API inside of each
# container is synthetic, no container has a network, and nothing is published.
set -eu
umask 077
cd "$(dirname "$0")/.."
tested=sacty-v2-contract:dev

for tool in docker git node; do
  if ! command -v "$tool" >/dev/null; then
    echo "$tool が必要です。" >&2
    exit 1
  fi
done
if [ ! -x bin/sacty-v2 ]; then
  echo '先に make build contract-image を実行してください。' >&2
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
dir=$(mktemp -d "$PWD/.local/handover.XXXXXX")
# An image of its own, not only a name: the product runs an image by its ID. So
# the containers of this run can be told apart from all others that use the
# tested image. The product would also treat the usual name as a demo.
run=${dir##*.}
image="sacty-v2-handover:$run"
template="sacty-v2-handover-$run"

# No setting, login, key or proxy of the caller may take part.
isolated() {
  env -i PATH="$PATH" HOME="$dir/home" TMPDIR="$dir/tmp" LC_ALL=C \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    DOCKER_HOST="$endpoint" DOCKER_CONFIG="$dir/home" "$@"
}
finish() {
  status=$?
  trap - EXIT HUP INT TERM
  isolated docker container rm -f "$template" >/dev/null 2>&1 || :
  if [ -e "$dir/unsettled" ]; then
    # Only the journal knows the containers that are left.
    echo "実行環境の終了を確認できないため、記録とイメージの名前 $image を残しました。$dir" >&2
    [ "$status" -ne 0 ] || status=1
  else
    # Removes only the image of this run. The tested one stays.
    isolated docker image rm "$image" >/dev/null 2>&1 || :
    rm -rf -- "$dir" || status=1
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "$dir/home" "$dir/tmp"
if ! isolated docker image inspect "$tested" >/dev/null 2>&1; then
  echo "試験用のイメージ $tested を確認できません。Docker の起動と make contract-image を確認してください。" >&2
  exit 1
fi
# The template never starts. Only a label is added to the tested content.
isolated docker container create --pull=never --network none --name "$template" "$tested" >/dev/null
isolated docker container commit --change "LABEL sacty-v2/handover=$run" "$template" "$image" >/dev/null
isolated docker container rm "$template" >/dev/null
isolated node --import tsx scripts/handover/main.ts --dir "$dir" --image "$image"
