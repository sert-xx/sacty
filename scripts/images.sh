#!/bin/sh
# Build or check sacty-base and its language images for one architecture.
# Nothing is pushed. See docker/images/README.md for the variables.
set -eu
cd "$(dirname "$0")/.."

usage() {
  echo '使い方: sh scripts/images.sh build|check [base|nodejs|nodejs-playwright|java|go|python ...]' >&2
  exit 2
}
[ "$#" -gt 0 ] || usage
action=$1
shift
case "$action" in build | check) ;; *) usage ;; esac
for name; do
  case "$name" in base | nodejs | nodejs-playwright | java | go | python) ;; *) usage ;; esac
  if [ "$action:$name" = build:base ] && [ -n "${SACTY_BASE_IMAGE:-}" ]; then
    echo 'SACTY_BASE_IMAGE は構築済みの親です。base を構築するときは指定を外してください。' >&2
    exit 2
  fi
done
if [ "$#" = 0 ]; then
  set -- nodejs nodejs-playwright java go python
  if [ -z "${SACTY_BASE_IMAGE:-}" ]; then set -- base "$@"; fi
fi

prefix=${IMAGE_PREFIX:-}
tag=${IMAGE_TAG:-dev}
arch=${ARCH:-$(docker version --format '{{.Server.Arch}}')}
base=${SACTY_BASE_IMAGE:-${prefix}sacty-base:$tag}

# Only SACTY_ variables become build arguments. The host may use a name such as
# CODEX_VERSION for something else. Without a value the Dockerfile default applies.
build() {
  if [ "$1" = base ]; then
    make worker
    docker build --platform "linux/$arch" --target worker -t "$2" \
      ${SACTY_PARENT_IMAGE:+--build-arg "BASE_IMAGE=$SACTY_PARENT_IMAGE"} \
      ${SACTY_GH_RELEASES:+--build-arg "GH_RELEASES=$SACTY_GH_RELEASES"} \
      ${SACTY_CODEX_VERSION:+--build-arg "CODEX_VERSION=$SACTY_CODEX_VERSION"} \
      ${SACTY_CLAUDE_VERSION:+--build-arg "CLAUDE_VERSION=$SACTY_CLAUDE_VERSION"} \
      -f docker/Dockerfile .
  else
    docker build --platform "linux/$arch" --target "$1" -t "$2" \
      --build-arg "SACTY_BASE_IMAGE=$base" \
      ${SACTY_JAVA_IMAGE:+--build-arg "JAVA_IMAGE=$SACTY_JAVA_IMAGE"} \
      ${SACTY_GO_IMAGE:+--build-arg "GO_IMAGE=$SACTY_GO_IMAGE"} \
      ${SACTY_PYTHON_IMAGE:+--build-arg "PYTHON_IMAGE=$SACTY_PYTHON_IMAGE"} \
      ${SACTY_PLAYWRIGHT_VERSION:+--build-arg "PLAYWRIGHT_VERSION=$SACTY_PLAYWRIGHT_VERSION"} \
      ${SACTY_PLAYWRIGHT_DOWNLOAD_HOST:+--build-arg "PLAYWRIGHT_DOWNLOAD_HOST=$SACTY_PLAYWRIGHT_DOWNLOAD_HOST"} \
      -f docker/images/Dockerfile docker/images
  fi
}

# Use the same limits and environment as a worker without extra settings.
check() {
  # Without arguments the worker prints its usage and exits with 2. This covers
  # the inherited entry point and, without --init, the init of the image itself.
  code=0
  docker run --rm --pull=never --platform "linux/$arch" --network none "$2" >/dev/null 2>&1 || code=$?
  if [ "$code" != 2 ]; then
    echo "$2 のワーカーを起動できません（終了コード $code）。イメージの有無と CPU の種類を確認してください。" >&2
    exit 1
  fi
  # Keep the sources, HOME and TMPDIR apart as the worker does. Go ignores a
  # go.mod directly in TMPDIR, and Codex warns about a home below TMPDIR.
  docker run --rm --init --pull=never --platform "linux/$arch" --network none \
    --read-only --tmpfs /tmp:rw,exec,nosuid,nodev,size=1g,mode=1777 \
    --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --memory 2g --cpus 2 \
    --entrypoint sh "$2" -euc '
      mkdir -p /tmp/check/source /tmp/check/home/tmp
      cd /tmp/check/source
      exec env -i "PATH=$PATH" HOME=/tmp/check/home TMPDIR=/tmp/check/home/tmp LANG=C.UTF-8 CI=1 sh -euc "$1" check "$2"
    ' check "$(cat docker/images/check.sh)" "$1"
}

for name; do
  image="${prefix}sacty-$name:$tag"
  if [ "$name" = base ]; then image=$base; fi
  echo "== $action $image (linux/$arch)"
  "$action" "$name" "$image"
done
echo "$action: OK"
