#!/bin/sh
# Follow the first use from the ready-to-use archive in dist/ alone. Start the
# demo, stop it during a request, start it again, apply the patch and run its
# tests. Then follow the sent back requests of test-review-cycle.sh with the same
# files. The agent is synthetic and nothing is published. Run make dist first.
set -eu
umask 077
cd "$(dirname "$0")/../.."
dist=$PWD/dist
cycle=$PWD/scripts/test-review-cycle.sh
port=${DEMO_PORT:-4799}
docker_config=${DOCKER_CONFIG:-$HOME/.docker}

fail() {
  echo "NG　$*" >&2
  exit 1
}
for tool in docker git jq node tar; do
  command -v "$tool" >/dev/null || fail "$tool が必要です。"
done
[ -f "$dist/SHA256SUMS" ] || fail '先に make dist を実行してください。'

server=""
lab=$(mktemp -d "${TMPDIR:-/tmp}/sacty-dist.XXXXXXXX")
cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  if [ -n "$server" ]; then
    kill -TERM "$server" 2>/dev/null || :
    wait "$server" 2>/dev/null || :
  fi
  # The journal is the only record of the containers that a failure left behind.
  if [ "$status" = 0 ]; then rm -rf -- "$lab"; else echo "記録を残しました。$lab" >&2; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if command -v sha256sum >/dev/null; then
  (cd "$dist" && sha256sum -c SHA256SUMS)
else
  (cd "$dist" && shasum -a 256 -c SHA256SUMS)
fi
archive=$(awk '$2 !~ /-source\.tar\.gz$/ { print $2 }' "$dist/SHA256SUMS")
mkdir "$lab/home"
tar -xzf "$dist/$archive" -C "$lab"
app=$lab/${archive%.tar.gz}
repo=$app/.local/demo/stock

# Another person's terminal: an empty HOME and none of the caller's variables.
as_recipient() {
  cd "$app"
  exec env -i PATH="$PATH" HOME="$lab/home" DOCKER_CONFIG="$docker_config" DEMO_PORT="$port" \
    ${DOCKER_HOST:+"DOCKER_HOST=$DOCKER_HOST"} "$@"
}
demo() { (as_recipient sh scripts/demo.sh "$@"); }
start() {
  : >"$lab/start.log"
  # Every step replaces the one before, so that the signal reaches the program.
  (as_recipient "$@") >"$lab/start.log" 2>&1 &
  server=$!
  n=0
  until url=$(grep -o 'http://127\.0\.0\.1:[0-9]*/#key=[^ ]*' "$lab/start.log"); do
    n=$((n+1))
    if [ "$n" -gt 600 ] || ! kill -0 "$server" 2>/dev/null; then
      sed 's/#key=.*/#key=.../' "$lab/start.log" >&2
      fail 'デモを起動できません。'
    fi
    sleep 1
  done
  [ "${url%%#*}" = "http://127.0.0.1:$port/" ] || fail '指定したポートで起動していません。'
}
stop() {
  kill -TERM "$server"
  wait "$server" || fail "デモが正常に停止しません（終了コード $?）。"
  server=""
}
tests_pass() { (cd "$repo" && node --test) >"$lab/test.log" 2>&1; }

echo '1/3　配布物だけでデモを起動し、依頼の途中で止める'
start sh demo.sh
node -e 'fetch(process.argv[1]).then(async (page) => process.exit(page.ok && (await page.text()).includes("<html") ? 0 : 1))' \
  "${url%%#*}" || fail '画面を開けません。'
id=$(demo create -mode quick -title '残数が負になる' -criterion '出庫数が在庫を超えたら 0 を返す' | awk 'NR==1{print $1}')
[ -n "$id" ] || fail '依頼できません。'
stop

echo '2/3　sacty up で同じ依頼を再開し、受け取ったパッチを適用する'
start DEMO_API_KEY=synthetic-offline-demo-value bin/sacty -config examples/sacty-v2.demo.yaml \
  -state .local/demo/sacty-v2 up --port "$port"
n=0
until demo -json show "$id" >"$lab/now" && jq -e '.task.state=="ready"' "$lab/now" >/dev/null; do
  n=$((n+1))
  if [ "$n" -gt 150 ]; then
    jq '{state: .task.state, stage: .task.stage, problem: .task.problem}' "$lab/now" >&2
    fail '再開した依頼が完了しません。'
  fi
  sleep 2
done
demo patch "$id" >"$lab/change.patch"
if tests_pass; then fail '変更前のテストが失敗しません。'; fi
git -C "$repo" apply --check "$lab/change.patch"
git -C "$repo" apply "$lab/change.patch"
tests_pass || fail "パッチを当てた後のテストが失敗しました。$(cat "$lab/test.log")"
git -C "$repo" apply -R "$lab/change.patch"

# Read the access URL from the private log, never from the process arguments.
node --input-type=module - "$lab/start.log" "$port" "$id" <<'JS'
import { readFileSync } from 'node:fs';
const [, , log, port, id] = process.argv;
const key = readFileSync(log, 'utf8').match(/#key=([a-f0-9]+)/)?.[1];
if (!key) process.exit(1);
const response = await fetch(`http://127.0.0.1:${port}/api/tasks/${encodeURIComponent(id)}`, {
  redirect: 'error',
  signal: AbortSignal.timeout(10_000),
  headers: { Authorization: `Bearer ${key}` },
});
if (!response.ok || (await response.json()).task.id !== id) process.exit(1);
JS
stop

# Starting the demo again must still reuse its image and the same journal.
start sh demo.sh
if grep -Fq '作業イメージを準備します' "$lab/start.log"; then fail '再開のたびにイメージを作り直しています。'; fi
demo -json show "$id" | jq -e '.task.state=="ready"' >/dev/null || fail '再開した依頼が見つかりません。'
stop

echo '3/3　質問、修正、再承認、パッチの適用を確かめる'
cp "$cycle" "$app/scripts/"
(as_recipient sh scripts/test-review-cycle.sh)

for name in .sacty .sacty-v2; do
  [ ! -e "$lab/home/$name" ] || fail "デモが利用者の保存先 $name を作りました。"
done
echo 'OK　配布物だけで、起動、停止、再開、修正、再承認、パッチの適用とテストを確認しました。'
