#!/bin/sh
# The contract image runs a real CLI with a synthetic loopback Responses provider.
set -eu
cd "$(dirname "$0")/.."
mkdir -p bin
lab=$(mktemp -d "$PWD/bin/sacty-home.XXXXXXXX")
trap 'rm -f "$lab/test.mjs" && rmdir "$lab"' EXIT
node_modules/.bin/esbuild apps/runtime/tests/runtime-home.test.ts --bundle --platform=node \
  --format=esm --target=node24 --log-level=warning "--outfile=$lab/test.mjs"
chmod 644 "$lab/test.mjs"
docker run --rm --pull=never --network none --user 1000:1000 --read-only \
  --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,size=320m,mode=1777 \
  -e SACTY_TEST_RUNTIME_HOME=1 --mount "type=bind,src=$lab/test.mjs,dst=/opt/test.mjs,readonly" \
  --entrypoint /usr/local/bin/node "$1" /opt/test.mjs
