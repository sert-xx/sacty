#!/bin/sh
# Exercise the access to GitHub in real containers with real Git, but without a
# network and only with synthetic logins. Nothing is pulled.
set -eu
cd "$(dirname "$0")/.."
fail() {
  echo "$1" >&2
  exit 1
}
if [ "$#" != 1 ]; then fail '使い方: sh scripts/test-docker-github.sh <構築済みのワーカー>'; fi
if [ -L .local ]; then fail '試験の保存先 .local にはリンクを使えません。'; fi
# The only use of the caller's Docker settings. A remote host is refused.
endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || :)
case "$endpoint" in
  unix:///*) ;;
  *) fail 'この試験は手元の Docker だけを使います。Docker の接続先を確認してください。' ;;
esac
if ! docker image inspect "$1" >/dev/null 2>&1; then
  fail "$1 を確認できません。Docker の起動と make image を確認してください。"
fi

# First the shipped publisher alone. It hands down only PATH to its commands, so
# the substitutes are found there.
for mode in volume stdin; do
auth=""
if [ "$mode" = volume ]; then auth="--tmpfs=/auth:ro"; fi
docker run --rm --network none -e "MODE=$mode" --read-only --user 1000:1000 \
  ${auth:+"$auth"} --tmpfs /tmp:rw,exec,mode=1777 --entrypoint sh -i "$1" -eu <<'TEST'
cd /tmp
export HOME=/tmp
git init -q -b main source
echo before > source/example
git -C source add example
git -C source -c user.name=Test -c user.email=test@example.invalid commit -qm base
git clone -q --bare source repo.git
git -C repo.git config uploadpack.allowFilter true
echo after > source/example
git -C source diff --full-index > patch
export BASE=$(git -C source rev-parse HEAD)
echo "$MODE" > mode
# The substitutes follow the named fault and what GitHub already has, never the
# number or the order of the calls.
: > fault
: > calls
mkdir tools
# Only the address is replaced. Everything else is the Git of the image.
cat >tools/git <<'MOCK'
#!/bin/sh
set -- -c url.file:///tmp/repo.git.insteadOf=https://github.com/test/example.git \
  -c protocol.file.allow=always "$@"
case "$*" in
  *" push "*) echo push >>/tmp/calls ;;
  *) exec /usr/bin/git "$@" ;;
esac
if [ "$(cat /tmp/fault)" != lose-push ]; then exec /usr/bin/git "$@"; fi
# The branch is created, but the answer does not arrive.
/usr/bin/git "$@" >/dev/null
echo 'fatal: the remote end hung up unexpectedly' >&2
exit 128
MOCK
# The login is put together, so that the search for it does not find this file.
cat >tools/gh <<'MOCK'
#!/bin/sh
set -eu
fault=$(cat /tmp/fault)
if [ "$(cat /tmp/mode)" = stdin ]; then
  test "$GH_TOKEN" = "fake""-ephemeral"
else
  test -z "${GH_TOKEN:-}"
  test "$GH_CONFIG_DIR" = /auth
fi
if [ "$fault" = offline ]; then exit 1; fi
case "$*" in
  "api --hostname github.com repos/test/example/pulls --include --method POST --input -")
    echo create >>/tmp/calls; test ! -f /tmp/body
    if [ "$fault" = refuse-create ]; then
      printf 'HTTP/2.0 422 Unprocessable Entity\r\n\r\n{}'
      exit 1
    fi
    cat >/tmp/body
    if [ "$fault" = lose-create ]; then exit 1; fi ;;
  "api "*"repos/test/example "*) echo test/example ;;
  "pr list "*)
    if test -f /tmp/body; then echo '[{"headRefName":"feat/issue-1-sacty-aaaaaaaaaaaaaaaa","isCrossRepository":false}]'
    else echo '[]'; fi ;;
  *) exit 1 ;;
esac
MOCK
chmod +x tools/git tools/gh
export PATH=/tmp/tools:$PATH
node -e 'console.log(JSON.stringify({
  bootstrap:process.env.MODE==="stdin"?"fake-ephemeral":undefined,
  github:"test/example", base:process.env.BASE, branch:"main", id:"a".repeat(32), issue:1,
  title:"example", message:"example\n\nSacty-Task: "+"a".repeat(32),
  patch:require("fs").readFileSync("patch","utf8"), body:"reviewed"
}))' > request
publish() {
  if [ "$MODE" = stdin ]; then /usr/local/bin/sacty-github --github-stdin <request
  else /usr/local/bin/sacty-github <request; fi
}
step=start
same() {
  if [ "$1" != "$2" ]; then
    echo "GitHub $MODE, $step: expected '$1', but got '$2'" >&2
    exit 1
  fi
}
# Only a proven reason reaches the standard output. A lost answer proves nothing.
fails() {
  step=$1
  echo "$step" >fault
  code=0
  publish >reason 2>>errors || code=$?
  : >fault
  same "1 $2" "$code $(cat reason)"
}
written() { paste -sd ' ' calls; }
branches() { git -C repo.git for-each-ref --format='%(refname:short)' refs/heads; }
ref=feat/issue-1-sacty-aaaaaaaaaaaaaaaa

fails offline '{"error":"unwritten"}'
same '' "$(written)"

# The real Git of the server refuses the branch.
git -C repo.git config receive.hideRefs refs/heads/feat
fails refuse-push '{"error":"refused"}'
git -C repo.git config --unset receive.hideRefs
same main "$(branches)"

fails lose-push ''
same 'push push' "$(written)"
tip=$(git -C repo.git rev-parse "refs/heads/$ref")
same after "$(git -C repo.git show "$tip":example)"
same "$BASE" "$(git -C repo.git rev-parse "$tip"^)"
# The commit names its task exactly as the request does.
message=$(node -p 'JSON.parse(require("fs").readFileSync("request","utf8")).message')
same "$message" "$(git -C repo.git log -1 --format=%B "$tip")"

fails refuse-create '{"error":"refused"}'
fails lose-create ''
node -e 'require("assert").deepStrictEqual(JSON.parse(require("fs").readFileSync("body","utf8")),
  {title:"example", body:"reviewed", head:process.argv[1], base:"main", draft:true})' "$ref"

step=reconcile
same "$tip" "$(publish)"
same "$tip" "$(publish)"
sed -i 's/+after/+other/' request
fails collision '{"error":"collision"}'
same "$tip" "$(git -C repo.git rev-parse "refs/heads/$ref")"
# Each was refused once and carried out once. Nothing was written after that.
same 'push push create create' "$(written)"

# Neither a repository nor the login is left behind or reported. Only the request
# of this test may contain the login. That also proves that the search works.
step=leftovers
same '' "$(find /tmp -maxdepth 1 -name 'sacty-*')"
expected=''
if [ "$MODE" = stdin ]; then expected=/tmp/request; fi
same "$expected" "$(grep -rlsF fake-ephemeral /tmp /proc/[0-9]*/environ || :)"
echo "GitHub $MODE: lost answers reconciled, refusals and collision told apart, no login left behind"
TEST
done

# Then the whole way through a manager. One container fetches the source with a
# lent login and changes it, another one publishes the change. The gh of the
# image reads the login. Only the answers of GitHub itself are substitutes.
login=synthetic-login-not-valid
docker=$(command -v docker)
run=$(date +%s)-$$
fixture=sacty-v2-github-test-$run
image=sacty-v2-github-test:$run
mkdir -p .local
# Short, because the absolute path of a socket is limited to 103 bytes.
dir=$(mktemp -d "$PWD/.local/gh.XXXXXX")
mkdir "$dir/bin" "$dir/home" "$dir/tmp"

# No setting, login or proxy of the caller may take part.
isolated() {
  env -i PATH="$dir/bin:$PATH" HOME="$dir/home" TMPDIR="$dir/tmp" LC_ALL=C \
    DOCKER_HOST="$endpoint" DOCKER_CONFIG="$dir/home" "$@"
}
cleanup() {
  if [ -s "$dir/pid" ]; then kill "$(cat "$dir/pid")" 2>/dev/null || :; fi
  wait
  isolated docker rm -f "$fixture" >/dev/null 2>&1 || :
  left=$(isolated docker ps -aq --filter "ancestor=$image" 2>/dev/null) || :
  # shellcheck disable=SC2086
  if [ -n "$left" ]; then isolated docker rm -f -v $left >/dev/null 2>&1 || :; fi
  isolated docker image rm "$image" >/dev/null 2>&1 || :
  rm -rf "${dir:?}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# These two take the place of the programs of the operator. The publisher is the
# only container that normally has a network. Here it gets none either.
cat >"$dir/bin/gh" <<EOF
#!/bin/sh
echo "\$*" >>"$dir/logins"
test "\$*" = 'auth token --hostname github.com' && echo $login
EOF
cat >"$dir/bin/docker" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >>"$dir/calls"
case "\${3:-} \$*" in
  *" --network "*) ;;
  "run --host "*)
    host=\$2
    shift 3
    set -- --host "\$host" run --network none "\$@"
    ;;
esac
exec "$docker" "\$@"
EOF
chmod +x "$dir/bin/gh" "$dir/bin/docker"

isolated docker run -i --name "$fixture" --pull=never --network none --user 0:0 \
  --mount "type=bind,src=$PWD/examples/stock,dst=/mnt/stock,readonly" \
  --mount "type=bind,src=$PWD/docker/demo-cli.mjs,dst=/mnt/claude,readonly" \
  --entrypoint sh "$1" -eu >"$dir/commit" <<'SETUP'
tools=/opt/sacty-test
mkdir "$tools"
cp /mnt/claude "$tools/claude"
cp -R /mnt/stock /tmp/source
cd /tmp/source
git init -q --template= -b main
git add .
git -c user.name=Test -c user.email=test@example.invalid commit -qm base
git clone -q --bare . "$tools/remote.git"
git -C "$tools/remote.git" config uploadpack.allowFilter true
cat >"$tools/git" <<'GIT'
#!/usr/local/bin/node
// Replaces the address of GitHub. A file transport never asks for a login, so
// every access first asks the helper that the caller has configured.
const { spawnSync } = require('node:child_process');
const { cpSync, existsSync } = require('node:fs');
const git = (args, options) => spawnSync('/usr/bin/git', args, options).status ?? 1;
const args = process.argv.slice(2);
let at = 0;
while (args[at] === '-c') at += 2;
if (['fetch', 'ls-remote', 'push'].includes(args[at])) {
  const input = 'protocol=https\nhost=github.com\n\n';
  if (git([...args.slice(0, at), 'credential', 'fill'], { input }) !== 0) process.exit(1);
  // The image is read-only, but a push has to be stored.
  if (!existsSync('/tmp/remote.git')) {
    cpSync('/opt/sacty-test/remote.git', '/tmp/remote.git', { recursive: true });
  }
}
const address = 'url.file:///tmp/remote.git.insteadOf=https://github.com/test/example.git';
process.exitCode = git(['-c', address, '-c', 'protocol.file.allow=always', ...args], { stdio: 'inherit' });
GIT
cat >"$tools/gh" <<'GH'
#!/bin/sh
# Answers in place of GitHub. The gh of the image has to find the login in the
# mounted directory, and nobody here may write to that directory.
set -eu
test "$(/usr/local/bin/gh auth token --hostname github.com </dev/null)" = synthetic-login-not-valid
if touch /auth/written 2>/dev/null; then exit 1; fi
case "$*" in
  "auth git-credential get") exec /usr/local/bin/gh "$@" ;;
  "api --hostname github.com repos/test/example "*) echo test/example ;;
  "pr list "*) echo '[]' ;;
  "api --hostname github.com repos/test/example/pulls --include --method POST --input -")
    grep -qF '"draft":true'
    cd /tmp/remote.git
    head=$(/usr/bin/git for-each-ref --format='%(refname)' refs/heads/feat)
    test "$(/usr/bin/git rev-parse "$head^")" = "$(/usr/bin/git rev-parse main)"
    /usr/bin/git show "$head:src/stock.mjs" | grep -qF 'Math.max(0, current - count)'
    ;;
  *) exit 1 ;;
esac
GH
chmod -R a+rX "$tools"
chmod 0755 "$tools/claude" "$tools/git" "$tools/gh"
git rev-parse HEAD
SETUP
isolated docker commit --change 'ENV PATH=/opt/sacty-test:/usr/local/bin:/usr/bin:/bin' \
  "$fixture" "$image" >/dev/null

# The settings require a provider. The manager never uses it.
cat >"$dir/manager.yaml" <<EOF
version: 1
defaults: { backend: manager }
projects:
  example:
    source: github
    github: test/example
    branch: main
    source_paths: [src, test]
    checks: [[node, --test]]
providers:
  codex:
    auth: { mode: api-key, secret: "env:SACTY_GITHUB_UNUSED" }
backends:
  local: { kind: docker, workspace: task, image: "$image", network: none }
  manager: { kind: manager, workspace: task, image: "$image", socket: ./api.sock }
EOF
# The shell only knows the process of the function, so the manager notes its own.
# shellcheck disable=SC2016
isolated sh -c 'echo "$$" >"$0"; exec "$@"' "$dir/pid" \
  node --import tsx apps/manager/src/main.ts -config "$dir/manager.yaml" -backend local -publish &
waited=0
until [ -S "$dir/api.sock" ]; do
  waited=$((waited + 1))
  if [ "$waited" -gt 20 ]; then fail 'Manager が接続を受け付けません。'; fi
  sleep 1
done

isolated SACTY_TEST_GITHUB_IMAGE="$image" SACTY_TEST_GITHUB_SOCKET="$dir/api.sock" \
  SACTY_TEST_GITHUB_COMMIT="$(cat "$dir/commit")" \
  node --import tsx --test packages/execution/tests/container-github.test.ts

# The test loads the source twice, but only the first time needs the login. The
# other one is for the publication.
if [ "$(wc -l <"$dir/logins")" -ne 2 ]; then fail '認証情報を読んだ回数が違います。'; fi
if grep -qF "$login" "$dir/calls"; then fail '認証情報が Docker の引数に含まれています。'; fi
if [ -n "$(isolated docker ps -aq --filter "ancestor=$image")" ]; then fail 'コンテナが残っています。'; fi
grep -o 'src=[0-9a-f]\{64\}' "$dir/calls" | cut -c 5- | sort -u >"$dir/volumes"
if [ "$(wc -l <"$dir/volumes")" -ne 2 ]; then fail '認証用のボリュームを特定できません。'; fi
isolated docker volume ls -q >"$dir/left"
if grep -qFx -f "$dir/volumes" "$dir/left"; then fail '認証用のボリュームが残っています。'; fi
echo 'GitHub through the manager: fetched, changed, checked and published, no login left behind'
