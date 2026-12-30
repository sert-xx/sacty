#!/bin/sh
# Exercise real ENOSPC and low free space without filling a host filesystem. The
# test is bundled into one file, so the image only needs Node.js to run it.
set -eu
cd "$(dirname "$0")/.."
mkdir -p bin
lab=$(mktemp -d "$PWD/bin/sacty-discovery.XXXXXXXX")
trap 'rm -f "$lab/test.mjs" && rmdir "$lab"' EXIT
node_modules/.bin/esbuild apps/runtime/tests/limited-space.test.ts --bundle --platform=node \
  --format=esm --target=node24 --log-level=warning "--outfile=$lab/test.mjs"
# The user in the container has to read it, whatever the umask is here.
chmod 644 "$lab/test.mjs"
docker run --rm --pull=never --network none --user 1000:1000 --read-only \
  --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,nosuid,nodev,size=2m,mode=1777 \
  -e SACTY_TEST_TINY_HOME=1 --mount "type=bind,src=$lab/test.mjs,dst=/opt/test.mjs,readonly" \
  --entrypoint /usr/local/bin/node "$1" /opt/test.mjs
