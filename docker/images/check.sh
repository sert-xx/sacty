# Runs inside an image. scripts/images.sh starts it with the worker's limits and
# without network access. PATH is the only variable taken from the image. The
# current directory is an empty source directory, apart from HOME and TMPDIR.
set -eu
test "$(id -u)" = 1000
git --version
gh --version
rg --version
node --version
node -e '
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1)))) throw new Error("Node.js 26.15.1 or later is required");
'
npm --version
codex --version
claude --version
# Kubernetes has no init of its own. The entry point starts this one there.
/usr/bin/tini --version

case "$1" in
  nodejs | nodejs-playwright)
    cat > sum.test.mjs <<'JS'
import assert from 'node:assert/strict';
import test from 'node:test';
test('sum', () => assert.equal(1 + 1, 2));
JS
    node --test
    python3 --version
    echo 'int main() { return 0; }' > native.cc
    make native
    ./native
    ;;
esac

case "$1" in
  base | nodejs) ;;
  nodejs-playwright)
    cat > browser.cjs <<'JS'
const { readdirSync, readlinkSync } = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { chromium } = require('/usr/local/lib/node_modules/@playwright/test');

function browserProcesses() {
  return readdirSync('/proc').filter((pid) => {
    try {
      return /^\d+$/.test(pid) && readlinkSync(`/proc/${pid}/exe`).startsWith('/opt/ms-playwright/');
    } catch {
      return false;
    }
  });
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<button onclick="this.textContent = 'after'">before</button>`);
  await page.click('button');
  if ((await page.textContent('button')) !== 'after') throw new Error('the page did not respond');
  if (!(await page.screenshot()).length) throw new Error('the screenshot is empty');
  console.log('chromium', browser.version());
  await browser.close();
  // The worker rejects a check that leaves processes behind after 400 ms.
  await sleep(400);
  if (browserProcesses().length) throw new Error('browser processes are still running');
})();
JS
    sacty-playwright node browser.cjs
    ;;
  java)
    cp -R /usr/local/share/sacty/java/. .
    mvn --version
    mvn --batch-mode --offline test
    # Maven also succeeds if it finds no test.
    grep -q 'tests="1"' target/surefire-reports/TEST-SumTest.xml
    test -d "$HOME/.m2/repository"

    # A defect has to fail the same command, and because of the test.
    rm -r target
    sed -i 's/left + right/left - right/' src/main/java/Sum.java
    echo 'The next run has to report one failure.'
    if mvn --batch-mode --offline test; then
      echo 'Maven accepted a failing test' >&2
      exit 1
    fi
    grep -q 'failures="1"' target/surefire-reports/TEST-SumTest.xml
    ;;
  go)
    go version
    test "$(go env GOTOOLCHAIN)" = local
    cat > go.mod <<'MOD'
module example

go 1.21
MOD
    cat > sum_test.go <<'GO'
package example

import "testing"

func TestSum(t *testing.T) {
	if got := len("a") + len("b"); got != 2 {
		t.Fatal(got)
	}
}
GO
    test -z "$(gofmt -l .)"
    go vet ./...
    # The race detector also covers the C toolchain.
    go test -race ./...
    ;;
  python)
    python3 --version
    python3 -c 'import bz2, ctypes, curses, dbm.gnu, lzma, readline, sqlite3, ssl, uuid, zlib, zoneinfo
import xml.parsers.expat
zoneinfo.ZoneInfo("Asia/Tokyo")'
    cat > test_sum.py <<'PY'
import unittest


class SumTest(unittest.TestCase):
    def test_sum(self):
        self.assertEqual(1 + 1, 2)
PY
    python3 -m venv venv
    venv/bin/pip --version
    venv/bin/python -m unittest
    ;;
  *)
    echo "unknown image: $1" >&2
    exit 2
    ;;
esac
