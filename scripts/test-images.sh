#!/bin/sh
# Test the commands issued by images.sh, the build files, the entry points of a work
# image and its record. Docker, Make and the programs are replaced with recorders,
# so this needs no daemon and no network.
set -eu
cd "$(dirname "$0")/.."
unset ARCH IMAGE_PREFIX IMAGE_TAG SACTY_BASE_IMAGE
lab=$(mktemp -d "${TMPDIR:-/tmp}/sacty-images.XXXXXXXX")
trap 'rm -rf "${lab:?}"' EXIT
export LOG="$lab/log"
export IMAGE_ID=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
cat > "$lab/docker" <<'MOCK'
#!/bin/sh
echo "docker $*" >> "$LOG"
case "$*" in
  version*) echo arm64 ;;
  'image inspect'*)
    if [ -n "${MISSING:-}" ]; then exit 1; fi
    echo "$IMAGE_ID"
    ;;
  run*--entrypoint*runtime_sha256*)
    shift $(($# - 4))
    printf '<%s>' "$@"
    echo
    ;;
  run*--entrypoint*)
    echo 'output of the check'
    for name; do :; done
    test "$name" != "${BROKEN:-}"
    ;;
  run*) exit "${ENTRY_CODE:-2}" ;;
esac
MOCK
cat > "$lab/make" <<'MOCK'
#!/bin/sh
echo "make $*" >> "$LOG"
MOCK
chmod +x "$lab/docker" "$lab/make"

images() {
  : > "$LOG"
  PATH="$lab:$PATH" sh scripts/images.sh "$@" >/dev/null 2>&1
}
fail() {
  echo "images.sh: $1" >&2
  exit 1
}
built() { sed -n 's/^docker build .* -t \([^ ]*\) .*/\1/p' "$LOG" | tr '\n' ' '; }
logged() { grep -Fq -e "$1" "$LOG" || fail "missing: $1"; }

for name in nodejs nodejs-playwright java go python; do
  grep -Eq "^FROM [^ ]+ AS $name\$" docker/images/Dockerfile || fail "no target: $name"
done
grep -q '^FROM nodejs AS nodejs-playwright$' docker/images/Dockerfile || fail 'browser image parent'

# Docker only warns about an undeclared argument, so check the names here.
base_args='BASE_IMAGE GH_RELEASES CODEX_VERSION CLAUDE_VERSION'
language_args='JAVA_IMAGE GO_IMAGE PYTHON_IMAGE PLAYWRIGHT_VERSION PLAYWRIGHT_DOWNLOAD_HOST'
for arg in $base_args; do
  grep -Eq "^ARG $arg=" docker/Dockerfile || fail "undeclared argument: $arg"
done
for arg in SACTY_BASE_IMAGE $language_args; do
  grep -Eq "^ARG $arg(=|\$)" docker/images/Dockerfile || fail "undeclared argument: $arg"
done
for arg in JAVA_IMAGE GO_IMAGE PYTHON_IMAGE; do
  grep -Eq "^ARG $arg=[^ @]+:[^ @]+@sha256:[0-9a-f]{64}\$" docker/images/Dockerfile || fail "not pinned: $arg"
done
grep -Eq '^ARG BASE_IMAGE=node:[^ @]+@sha256:[0-9a-f]{64}$' docker/Dockerfile || fail 'not pinned: BASE_IMAGE'

# Only the language image for Go projects contains a Go toolchain.
if grep -Eiq 'golang|go build' docker/Dockerfile docker/Dockerfile.test Makefile; then fail 'Go in the build of the product'; fi

# The build context is an allow list. A build would miss a file outside of it.
awk '$1 == "COPY" && !/--from=/ { for (i = 2; i < NF; i++) if ($i !~ /^--/) print $i }' \
  docker/Dockerfile docker/Dockerfile.test |
  while read -r source; do
    grep -Fxq "!$source" .dockerignore || fail "not in the build context: $source"
  done

# The entry points of a work image pass on every argument as it is.
for name in node sacty-runtime; do
  cat > "$lab/$name" <<'MOCK'
#!/bin/sh
printf '<%s>' "${0##*/}" "$@" >> "$LOG"
MOCK
  chmod +x "$lab/$name"
done
entry() {
  sed "s|/usr/local/bin/|$lab/|g" "docker/$1" > "$lab/entry"
  shift
  : > "$LOG"
  sh "$lab/entry" "$@"
}
entry sacty-runtime serve 'a  b' '' '$HOME'
test "$(cat "$LOG")" = '<node></usr/local/lib/sacty/runtime.mjs><serve><a  b><><$HOME>' || fail "runtime: $(cat "$LOG")"
entry sacty-github --github-stdin
test "$(cat "$LOG")" = '<sacty-runtime><github><--github-stdin>' || fail "publisher: $(cat "$LOG")"

# The variable that images.sh reads for a build argument.
variable() {
  case "$1" in
    BASE_IMAGE) echo SACTY_PARENT_IMAGE ;;
    *) echo "SACTY_$1" ;;
  esac
}
# Unprefixed names from the host must never change a build.
for arg in $base_args $language_args; do
  unset "$(variable "$arg")"
  export "$arg=unwanted"
done

images build
test "$(built)" = 'sacty-base:dev sacty-nodejs:dev sacty-nodejs-playwright:dev sacty-java:dev sacty-go:dev sacty-python:dev ' ||
  fail "default images: $(built)"
test "$(head -n 2 "$LOG" | tail -n 1)" = 'make worker' || fail 'the program is not bundled first'
logged '--platform linux/arm64 --target worker -t sacty-base:dev'
passed=$(grep -o -e '--build-arg [^ ]*' "$LOG" | sort -u)
test "$passed" = '--build-arg SACTY_BASE_IMAGE=sacty-base:dev' || fail "default arguments: $passed"

(
  for arg in $base_args $language_args; do
    export "$(variable "$arg")=custom/$arg"
  done
  images build base java
)
for arg in $base_args $language_args; do
  logged "--build-arg $arg=custom/$arg "
done

# An external parent replaces sacty-base, which must not be rebuilt.
(
  export SACTY_BASE_IMAGE=mirror.example/base:1 IMAGE_PREFIX=registry.example/team/ IMAGE_TAG=1-amd64 ARCH=amd64
  images build
)
case "$(built)" in
  'registry.example/team/sacty-nodejs:1-amd64 '*) ;;
  *) fail "external parent: $(built)" ;;
esac
if grep -q -e '^make' -e '--target worker' "$LOG"; then fail 'rebuilt an external parent'; fi
logged '--platform linux/amd64 --target java'
logged '--build-arg SACTY_BASE_IMAGE=mirror.example/base:1'
if (
  export SACTY_BASE_IMAGE=mirror.example/base:1
  images build base
); then fail 'accepted a build of an external parent'; fi
test ! -s "$LOG" || fail 'ran a command for an external parent'

# "check base" covers the parent in use, whatever the output names are.
(
  export SACTY_BASE_IMAGE=mirror.example/base:1 IMAGE_PREFIX=registry.example/team/
  images check base
)
logged '--network none mirror.example/base:1'
logged '--entrypoint sh mirror.example/base:1'
if grep -Fq sacty-base: "$LOG"; then fail 'checked another parent'; fi
images check base
logged '--entrypoint sh sacty-base:dev'

images check java
logged '--network none --read-only'
logged '--entrypoint sh sacty-java:dev'
logged 'cd /tmp/check/source'
logged 'HOME=/tmp/check/home TMPDIR=/tmp/check/home/tmp '
if (
  export ENTRY_CODE=127
  images check java
); then fail 'accepted a broken entry point'; fi
if images build ruby; then fail 'accepted an unknown image'; fi
test ! -s "$LOG" || fail 'ran a command for an unknown image'

# A record needs the bundled program, which may not exist yet. Use a copy of the
# scripts with another one, whose SHA-256 is known, and the real Node.js.
rm "$lab/node"
mkdir -p "$lab/tree/scripts" "$lab/tree/docker/images" "$lab/tree/bin"
cp scripts/images.sh "$lab/tree/scripts/"
cp docker/images/check.sh docker/images/describe.sh "$lab/tree/docker/images/"
printf abc > "$lab/tree/bin/sacty-runtime"
program=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
record() {
  : > "$LOG"
  PATH="$lab:$PATH" sh "$lab/tree/scripts/images.sh" record "$@" 2>"$lab/messages"
}
recorded=$(record base java) || fail "record: $(cat "$lab/messages")"
test "$recorded" = "<base><sacty-base:dev><$IMAGE_ID><$program>
<java><sacty-java:dev><$IMAGE_ID><$program>" || fail "record: $recorded"
# The check and the record are about the same image, even if the tag moves.
logged "--network none $IMAGE_ID"
logged "--entrypoint sh $IMAGE_ID"
if grep -Eq '^docker run .* sacty-(base|java):' "$LOG"; then fail 'recorded a tag'; fi

# Usage: refused <message> <variable>=<value> <image>...
refused() {
  message=$1
  shift
  if recorded=$(
    export "$1"
    shift
    record "$@"
  ); then fail "recorded in spite of: $message"; fi
  grep -Fq "$message" "$lab/messages" || fail "record: $(cat "$lab/messages")"
  test -z "$recorded" || fail "a part of a record: $recorded"
}
refused '== record sacty-java:dev' BROKEN=java base java
refused 'ワーカーを起動できません' ENTRY_CODE=127 java
refused '手元の Docker にありません' MISSING=1 java
refused '同じ種類の CPU' ARCH=amd64 java
# Like the ready-to-use distribution, the copy has no Makefile.
: > "$LOG"
PATH="$lab:$PATH" sh "$lab/tree/scripts/images.sh" build base >/dev/null 2>&1 || fail 'needs a Makefile'
logged '--target worker -t sacty-base:dev'
if grep -q '^make' "$LOG"; then fail 'bundled a program without its sources'; fi
rm "$lab/tree/bin/sacty-runtime"
refused 'bin/sacty-runtime がありません' MISSING= java

# What an image says about itself. Only Node.js is real here.
mkdir "$lab/tools"
for tool in npm git gh rg tini codex claude java mvn; do
  printf '#!/bin/sh\necho "%s 1.2.3 (build 4)"\necho details\n' "$tool" > "$lab/tools/$tool"
done
chmod +x "$lab"/tools/*
printf abc > "$lab/program"
sed -e "s|/usr/local/lib/sacty/runtime.mjs|$lab/program|" -e "s|/usr/bin/tini|$lab/tools/tini|" \
  docker/images/describe.sh > "$lab/entry"
describe() { PATH="$lab/tools:$PATH" sh "$lab/entry" java registry.example/sacty-java:1 "$IMAGE_ID" "$1" 2>/dev/null; }
described=$(describe "$program") || fail 'no description'
printf '%s\n' "$described" | node -e '
  const assert = require("node:assert/strict");
  const [id, runtime_sha256] = process.argv.slice(1);
  const { platform, tools, ...rest } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  assert.deepEqual(rest, { name: "sacty-java", image: "registry.example/sacty-java:1", id, runtime_sha256 });
  assert.match(platform, /^linux\/(amd64|arm64)$/);
  const { node, ...others } = tools;
  assert.equal(node, process.version);
  assert.deepEqual(Object.keys(others), ["npm", "git", "gh", "rg", "tini", "codex", "claude", "java", "maven"]);
  assert.equal(others.maven, "mvn 1.2.3 (build 4)");
' "$IMAGE_ID" "$program" || fail "description: $described"
if describe "${program%?}0" >/dev/null; then fail 'described another program'; fi
printf '#!/bin/sh\n' > "$lab/tools/mvn"
if describe "$program" >/dev/null; then fail 'described a tool without a version'; fi
echo 'images.sh: build order, arguments, pins, context, entry points, external parent, limits, records and rejected input OK'
