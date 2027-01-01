#!/bin/sh
# Build or check sacty-base and its language images for one architecture, or check
# them and record what they contain. Nothing is pushed. See docker/images/README.md
# for the variables.
set -eu
cd "$(dirname "$0")/.."

usage() {
  echo '使い方: sh scripts/images.sh build|check|record [base|nodejs|nodejs-playwright|java|go|python ...]' >&2
  exit 2
}
[ "$#" -gt 0 ] || usage
action=$1
shift
case "$action" in build | check | record) ;; *) usage ;; esac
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

# A record is about what ran here: on a CPU of this kind, with the program that is
# distributed along with the images. Only the record goes to the standard output.
if [ "$action" = record ]; then
  exec 3>&1 >&2
  if [ "$arch" != "$(docker version --format '{{.Server.Arch}}')" ]; then
    echo "linux/$arch の記録は、同じ種類の CPU で動く Docker で作ってください。" >&2
    exit 1
  fi
  if [ ! -f bin/sacty-runtime ]; then
    echo 'イメージと一緒に配る bin/sacty-runtime がありません。ソースからは make worker で作れます。' >&2
    exit 1
  fi
  runtime=$(node -p 'require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync("bin/sacty-runtime")).digest("hex")')
fi
records=

# Only SACTY_ variables become build arguments. The host may use a name such as
# CODEX_VERSION for something else. Without a value the Dockerfile default applies.
build() {
  if [ "$1" = base ]; then
    # The ready-to-use distribution has the bundled program instead of a Makefile.
    if [ -f Makefile ]; then make worker; fi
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

# Run a script of docker/images in an image and pass on the other arguments. Use
# the same limits and environment as a worker without extra settings.
inside() {
  target=$1
  # The substitution drops the last line break. Not every shell ends a here-document
  # without it, so add it again.
  script="$(cat "docker/images/$2")
"
  shift 2
  # Keep the sources, HOME and TMPDIR apart as the worker does. Go ignores a
  # go.mod directly in TMPDIR, and Codex warns about a home below TMPDIR.
  docker run --rm --init --pull=never --platform "linux/$arch" --network none \
    --read-only --tmpfs /tmp:rw,exec,nosuid,nodev,size=1g,mode=1777 \
    --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --memory 2g --cpus 2 \
    --entrypoint sh "$target" -euc '
      mkdir -p /tmp/check/source /tmp/check/home/tmp
      cd /tmp/check/source
      script=$1
      shift
      exec env -i "PATH=$PATH" HOME=/tmp/check/home TMPDIR=/tmp/check/home/tmp LANG=C.UTF-8 CI=1 sh -euc "$script" check "$@"
    ' check "$script" "$@"
}

check() {
  # Without arguments the worker prints its usage and exits with 2. This covers
  # the inherited entry point and, without --init, the init of the image itself.
  code=0
  docker run --rm --pull=never --platform "linux/$arch" --network none "$2" >/dev/null 2>&1 || code=$?
  if [ "$code" != 2 ]; then
    echo "$2 のワーカーを起動できません（終了コード ${code}）。イメージの有無と CPU の種類を確認してください。" >&2
    exit 1
  fi
  inside "$2" check.sh "$1"
}

record() {
  if ! id=$(docker image inspect --format '{{.Id}}' "$2"); then
    echo "$2 が手元の Docker にありません。先に構築するか取得してください。" >&2
    exit 1
  fi
  # A tag can move at any time. The ID keeps the check and the record on one image.
  check "$1" "$id"
  line=$(inside "$id" describe.sh "$1" "$2" "$id" "$runtime")
  records="$records$line
"
}

for name; do
  image="${prefix}sacty-$name:$tag"
  if [ "$name" = base ]; then image=$base; fi
  echo "== $action $image (linux/$arch)"
  "$action" "$name" "$image"
done
# Nothing is recorded unless every image passed.
if [ "$action" = record ]; then printf '%s' "$records" >&3; fi
echo "$action: OK"
