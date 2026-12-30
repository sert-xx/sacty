#!/bin/sh
# Build docker/Dockerfile.npm with a small synthetic project, then run its
# sacty-npm with a worker's limits. The project's only dependency is a local
# archive. Only the test image named here is created, and it is removed again.
set -eu
cd "$(dirname "$0")/.."
if [ "$#" != 2 ]; then
  echo '使い方: sh scripts/test-npm-image.sh <構築済みのワーカー> <試験用に作るイメージ>' >&2
  exit 2
fi
worker=$1
image=$2
if ! docker image inspect "$worker" >/dev/null 2>&1; then
  echo "$worker がありません。先に make image で構築してください。" >&2
  exit 1
fi
if docker image inspect "$image" >/dev/null 2>&1; then
  echo "$image は既にあります。上書きしないため、別の名前を指定してください。" >&2
  exit 1
fi

lab=$(mktemp -d "${TMPDIR:-/tmp}/sacty-npm.XXXXXXXX")
built=""
cleanup() {
  if [ -n "$built" ]; then docker image rm "$image" >/dev/null || :; fi
  rm -rf "${lab:?}"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

mkdir -p "$lab/package" "$lab/inputs/vendor" "$lab/inputs/packages/text"
cat > "$lab/package/package.json" <<'JSON'
{
  "name": "fixture-tool",
  "version": "1.0.0",
  "type": "module",
  "exports": "./index.mjs",
  "bin": { "fixture-tool": "cli.mjs" }
}
JSON
echo 'export const size = (text) => text.length;' > "$lab/package/index.mjs"
cat > "$lab/package/cli.mjs" <<'JS'
#!/usr/bin/env node
import { size } from './index.mjs';
console.log(size(process.argv[2]));
JS
COPYFILE_DISABLE=1 tar -czf "$lab/inputs/vendor/fixture-tool.tgz" -C "$lab" package

cat > "$lab/inputs/package.json" <<'JSON'
{
  "name": "fixture",
  "version": "1.0.0",
  "private": true,
  "workspaces": ["packages/*"],
  "dependencies": { "fixture-tool": "file:vendor/fixture-tool.tgz" }
}
JSON
cat > "$lab/inputs/packages/text/package.json" <<'JSON'
{
  "name": "@fixture/text",
  "version": "1.0.0",
  "type": "module",
  "exports": "./index.mjs"
}
JSON
cat > "$lab/inputs/package-lock.json" <<'JSON'
{
  "name": "fixture",
  "version": "1.0.0",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": {
      "name": "fixture",
      "version": "1.0.0",
      "workspaces": ["packages/*"],
      "dependencies": { "fixture-tool": "file:vendor/fixture-tool.tgz" }
    },
    "node_modules/@fixture/text": { "resolved": "packages/text", "link": true },
    "node_modules/fixture-tool": {
      "version": "1.0.0",
      "resolved": "file:vendor/fixture-tool.tgz",
      "bin": { "fixture-tool": "cli.mjs" }
    },
    "packages/text": { "name": "@fixture/text", "version": "1.0.0" }
  }
}
JSON
# An operator with a strict umask must still get an image the worker can read.
chmod 600 "$lab/inputs/package.json" "$lab/inputs/package-lock.json" "$lab/inputs/packages/text/package.json"

docker build --build-context "inputs=$lab/inputs" --build-arg "WORKER_IMAGE=$worker" \
  -t "$image" -f docker/Dockerfile.npm docker
built=1

docker run --rm -i --pull=never --network none --read-only --user 1000:1000 \
  --tmpfs /tmp:rw,exec,nosuid,nodev,size=256m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --memory 1g \
  --entrypoint sh "$image" -eu <<'TEST'
export HOME=/tmp/home TMPDIR=/tmp/scratch
mkdir -p "$HOME" "$TMPDIR" /tmp/project/packages/text
cd /tmp/project
for file in package.json package-lock.json packages/text/package.json; do
  cp "/opt/sacty-npm/$file" "$file"
done
echo "export const label = 'first';" > packages/text/index.mjs
cat > check.mjs <<'JS'
import { label } from '@fixture/text';
import { size } from 'fixture-tool';
console.log(label, size(label));
JS

expect() {
  want=$1
  shift
  code=0
  sacty-npm "$@" >/tmp/out 2>&1 </dev/null || code=$?
  if [ "$code" != "$want" ]; then
    echo "sacty-npm $*: exit $code, expected $want" >&2
    cat /tmp/out >&2
    exit 1
  fi
}
printed() {
  if ! grep -qx "$1" /tmp/out; then
    echo "missing output: $1" >&2
    cat /tmp/out >&2
    exit 1
  fi
}

# Dependencies come from the image, workspaces from the source under test.
expect 0 node check.mjs
printed 'first 5'
echo "export const label = 'second';" > packages/text/index.mjs
expect 0 node check.mjs --then fixture-tool abc
printed 'second 6'
printed 3

# A failing tool keeps its status, except for the reserved one.
expect 3 node -e 'process.exit(3)'
expect 1 node -e 'process.exit(78)'

# A changed or missing definition stops before the tool, with one line.
for file in package.json package-lock.json packages/text/package.json; do
  cp "$file" /tmp/kept
  sed -i 's/"version": "1.0.0"/"version": "1.0.1"/' "$file"
  expect 78 touch /tmp/ran
  test "$(wc -l </tmp/out)" -eq 1
  rm "$file"
  expect 78 touch /tmp/ran
  cp /tmp/kept "$file"
done
if [ -e /tmp/ran ]; then echo 'a tool ran without matching dependencies' >&2; exit 1; fi
expect 0 node check.mjs

# Nothing is installed into the source, and no copy is left behind.
test ! -e node_modules
test -z "$(ls -A "$TMPDIR")"
echo 'sacty-npm: dependencies, workspaces, exit status and mismatch OK'
TEST
