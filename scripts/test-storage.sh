#!/bin/sh
# Check the shared journal on disposable PostgreSQL and MySQL servers. They
# listen on loopback only, and every credential is a random fixture.
#
#   SACTY_STORAGE_ONLY=1 sh scripts/test-storage.sh   only packages/storage, needs npm ci
#   sh scripts/test-storage.sh                        also the programs, needs make demo-setup
set -eu
umask 077
cd "$(dirname "$0")/.."

storage_only=${SACTY_STORAGE_ONLY:-}
case "$storage_only" in
  '' | 1) ;;
  *) echo 'SACTY_STORAGE_ONLY には 1 だけを指定できます。' >&2; exit 2 ;;
esac
# The caller's settings could select another database, repository or account.
# awk prints only the names.
for name in $(awk 'BEGIN { for (k in ENVIRON) if (k ~ /^(SACTY_|PG|MYSQL_|GIT_|GH_|GITHUB_)[A-Za-z0-9_]*$/) print k }'); do
  unset "$name"
done
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# With a remote Docker, the published port would belong to another host, and the
# same port on this one could lead to the database of someone else.
case "$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || :)" in
  unix:///*) ;;
  *) echo 'この試験は手元の Docker だけを使います。Docker の起動と接続先を確認してください。' >&2; exit 1 ;;
esac
if [ ! -x node_modules/.bin/tsx ]; then
  echo '依存がありません。先に npm ci を実行してください。' >&2
  exit 1
fi
if [ -z "$storage_only" ]; then
  for program in bin/sacty-v2 bin/sacty-manager; do
    if [ "$(head -n 1 "$program" 2>/dev/null)" != '#!/usr/bin/env node' ]; then
      echo "Node.js 用の $program がありません。先に make demo-setup を実行してください。" >&2
      exit 1
    fi
  done
  if ! docker image inspect sacty-v2-demo:dev >/dev/null 2>&1; then
    echo 'sacty-v2-demo:dev がありません。先に make demo-setup を実行してください。' >&2
    exit 1
  fi
fi

password=$(openssl rand -hex 16)
root_password=$(openssl rand -hex 16)
created=$(mktemp -d /tmp/sacty-storage.XXXXXXXX)
dir=$(cd "$created" && pwd -P)
# Names everything that belongs to this run, so that nothing else is removed.
run=${dir##*/}
network=""
controller=""
manager=""
paused=""
driver=""
phase=""

# Prints the end of a file, unless it contains a credential.
show_end() {
  if [ -s "$1" ] && ! grep -Fq -e "$password" -e "$root_password" "$1"; then tail -n "$2" "$1" >&2; fi
}

# Tells where the programs have stopped. It only prints names that the product
# defines. A message, a question or an answer could repeat private text.
explain() {
  echo "$driver: 段階「${phase}」、最後の操作 $(cat "$dir/operation" 2>/dev/null)" >&2
  for id in $(sacty -json list 2>/dev/null | jq -r '.[].id'); do
    sacty -json show "$id" 2>/dev/null | jq -r --arg id "$id" '
      def code: if type=="string" and test("^[a-z_-]{1,40}$") then . else "-" end;
      def codes: map(code) | join(",");
      ["  依頼", $id[0:8],
       "state=" + (.task.state | code),
       "stage=" + (.task.stage | code),
       "problem=" + (.task.problem.code | code),
       "judgment=" + (.judgment.verdict | code),
       "runs=" + (.task.runs | tostring),
       "actions=" + (.actions // [] | codes),
       "events=" + ((.history // [])[-8:] | map(.kind) | codes)] | join(" ")' >&2
  done
}

cleanup() {
  status=$?
  trap '' HUP INT TERM
  set +e
  if [ -n "$paused" ]; then docker unpause "$paused" >/dev/null 2>&1; fi
  # Everything they work on is removed below, so they need not finish it.
  for pid in $controller $manager; do
    kill -KILL "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
  done
  # Nothing changes the tasks any more, and the databases still exist.
  if [ "$status" -ne 0 ] && [ -n "$driver" ]; then explain; fi
  if [ -n "$network" ]; then
    for id in $(docker ps -aq --filter "network=$network"); do docker rm -f -v "$id" >/dev/null 2>&1; done
    docker network rm "$network" >/dev/null 2>&1
  fi
  docker rm -f -v "$run-postgres" "$run-mysql" >/dev/null 2>&1
  if [ -n "$(docker ps -aq --filter "name=$run")$(docker network ls -q --filter "name=$run")" ]; then
    echo "試験用の資源を片付けられません。名前に $run を含むコンテナとネットワークを確認してください。" >&2
    status=1
  fi
  if [ "$status" -ne 0 ]; then show_end "$dir/log" 20; fi
  rm -rf -- "$dir"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

fail() {
  echo "${driver:+$driver: }$1" >&2
  exit 1
}

# Prints the published address of a database and accepts nothing but loopback.
address() {
  published=$(docker port "$run-$1" "$2/tcp")
  case "$published" in
    127.0.0.1: | 127.0.0.1:*[!0-9]*) ;;
    127.0.0.1:*) echo "$published"; return ;;
  esac
  fail 'データベースのポートがループバックに限定されていません'
}

POSTGRES_PASSWORD="$password" docker run -d --name "$run-postgres" -p 127.0.0.1::5432 \
  --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD -e POSTGRES_USER=sacty -e POSTGRES_DB=sacty_test \
  postgres:17 >/dev/null
MYSQL_PASSWORD="$password" MYSQL_ROOT_PASSWORD="$root_password" docker run -d --name "$run-mysql" -p 127.0.0.1::3306 \
  --tmpfs /var/lib/mysql -e MYSQL_ROOT_PASSWORD -e MYSQL_USER=sacty -e MYSQL_PASSWORD -e MYSQL_DATABASE=sacty_test \
  mysql:8.4 >/dev/null
postgres_address=$(address postgres 5432)
mysql_address=$(address mysql 3306)

# The servers that only prepare the first start do not listen on TCP.
tries=0
until docker exec "$run-postgres" pg_isready -q -h 127.0.0.1 -U sacty -d sacty_test &&
  docker exec "$run-mysql" mysqladmin ping -h 127.0.0.1 --silent >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -le 90 ] || fail 'データベースが起動しません'
  sleep 1
done
# The tests need empty databases and leave their tasks behind. The programs
# count their own tasks, so everyone gets a separate database.
for database in sacty_journal_test sacty_application_test; do
  docker exec "$run-postgres" createdb -U sacty "$database"
  MYSQL_PWD="$root_password" docker exec -e MYSQL_PWD "$run-mysql" mysql -u root \
    -e "CREATE DATABASE $database; GRANT ALL ON $database.* TO sacty"
done

# Runs a command with the addresses of one database on both servers.
with_servers() {
  database=$1
  shift
  SACTY_TEST_POSTGRES_URL="postgres://sacty:$password@$postgres_address/$database" \
    SACTY_TEST_MYSQL_URL="mysql://sacty:$password@$mysql_address/$database" "$@"
}
test_servers() {
  database=$1
  shift
  if ! with_servers "$database" sh scripts/selected-tests.sh 'SACTY_TEST_(POSTGRES|MYSQL)_URL' "$@" >"$dir/tests"; then
    show_end "$dir/tests" 100
    fail "$* のデータベース試験に失敗しました"
  fi
  # Tests without a database are skipped, which would also count as a success.
  grep -Eq 'skipped 0([^0-9]|$)' "$dir/tests" || fail "$* に実行されなかった試験があります"
  echo "PostgreSQL / MySQL: $* の試験 OK"
}

test_servers sacty_journal_test packages/storage
if [ -n "$storage_only" ]; then exit 0; fi
with_servers sacty_journal_test npm run --silent verify:bundle

# No login or setting of the caller may take part. Docker keeps its own settings.
export DOCKER_CONFIG="${DOCKER_CONFIG:-${HOME:-}/.docker}"
export HOME="$dir/home"
mkdir "$dir/home" "$dir/stock"
cp -R examples/stock/README.md examples/stock/src examples/stock/test "$dir/stock/"
git -C "$dir/stock" init -q --template= -b main
git -C "$dir/stock" add -- README.md src test
git -C "$dir/stock" -c user.name='Sacty v2 Test' -c user.email=test@example.invalid commit -qm 'test: 在庫の合成サンプル'

# The workers get a network of their own. It has no way out, and it tells them
# from the workers of others.
network=$run
docker network create --internal "$network" >/dev/null
cat >"$dir/manager.yaml" <<YAML
version: 1
defaults: {context: stock, backend: manager, concurrency: 3, timeout_seconds: 60}
projects:
  stock:
    path: $dir/stock
    branch: main
    backends: [manager]
    checks: [[node, --test]]
    source_paths: [src, test]
    allowed_paths: [src/stock.mjs]
contexts: {stock: {}}
providers:
  claude: {auth: {mode: api-key, secret: 'env:SACTY_TEST_KEY'}}
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_KEY'}}
backends:
  local: {kind: docker, workspace: task, image: 'sacty-v2-demo:dev', network: $network}
  manager: {kind: manager, workspace: task, image: 'sacty-v2-demo:dev', socket: $dir/api.sock}
YAML
# It starts before the variables below exist, because it needs no database.
bin/sacty-manager -config "$dir/manager.yaml" -backend local >>"$dir/log" 2>&1 &
manager=$!
tries=0
until [ -S "$dir/api.sock" ]; do
  kill -0 "$manager" 2>/dev/null || fail 'Manager が終了しました'
  tries=$((tries + 1))
  [ "$tries" -lt 100 ] || fail 'Manager が起動しません'
  sleep 0.1
done
export SACTY_TEST_KEY=synthetic-offline-value

# Keeps the name of the command in a file, because most calls run in a subshell.
# The arguments are left out. They can contain what a person wrote.
record() {
  for word in "$@"; do
    case "$word" in
      -*) ;;
      *) echo "$word" >"$dir/operation"; return ;;
    esac
  done
}
# Every call is a new process that knows the task only from the database.
sacty() {
  record "$@"
  bin/sacty-v2 -config "$dir/config.yaml" -state "$dir/reader" "$@"
}
create() {
  sacty -json create -project stock "$@" | jq -er .id
}
quick() {
  create -mode quick -title '負の在庫も対象かを確認' -criterion '在庫不足は 0' "$@"
}
drain() {
  record work
  bin/sacty-v2 -config "$dir/config.yaml" -state "$dir/$1" work -drain
}
start_controller() {
  bin/sacty-v2 -config "$dir/config.yaml" -state "$dir/$1" work >>"$dir/log" 2>&1 &
  controller=$!
}
# Reports the purpose of a failed check instead of the data.
check() {
  purpose=$1
  shift
  jq -e "$@" >/dev/null || fail "$purpose"
}
held='保存先の実行権を取得または更新できません'
not_now='現在の状態ではこの操作はできません'
not_ready='検証とレビューが完了した差分はありません'
outdated='内容が更新されました'
stopped='引き継ぎが停止中です'
objected='不採用または参考利用の停止があります'
# Any other error, such as a lost connection, would hide a missing guard. The
# log only gets a refusal that was not expected.
refuse() {
  reason=$1
  shift
  if sacty "$@" >"$dir/refused" 2>"$dir/refusal"; then fail "$1 を拒否しません"; fi
  if grep -Fq "$password" "$dir/refusal"; then fail "$1 の拒否に認証情報が含まれます"; fi
  if ! grep -Fq "$reason" "$dir/refusal"; then
    cat "$dir/refusal" >>"$dir/log"
    fail "$1 が想定と異なる理由で失敗しました"
  fi
  test ! -s "$dir/refused" || fail "拒否した $1 が結果を出力しました"
}
# Waits for a state and, if given, for the code of its problem. Leaves the
# details of the task in "new". The controller has to stay alive. A task that
# waits for a person anywhere else does not go on by itself.
await() {
  tries=0
  until sacty -json show "$task" >"$dir/new" 2>>"$dir/log" &&
    jq -e --arg state "$1" --arg problem "${3:-}" \
      '.task.state==$state and ($problem=="" or .task.problem.code==$problem)' "$dir/new" >/dev/null; do
    if jq -e '.task.state as $s | ["queued","running","cleaning","stopping"] | index($s)==null' \
      "$dir/new" >/dev/null 2>&1; then fail "依頼が $1 ${3:-} 以外で止まりました"; fi
    kill -0 "$controller" 2>/dev/null || fail '処理中の CLI が終了しました'
    tries=$((tries + 1))
    [ "$tries" -le 120 ] || fail "依頼が $1 になりません"
    sleep "$2"
  done
}

for driver in postgres mysql; do
  echo "$driver: CLI の強制終了、引き継ぎ、承認を検査します"
  if [ "$driver" = postgres ]; then
    SACTY_TEST_DSN="postgres://sacty:$password@$postgres_address/sacty_test?sslmode=disable"
  else
    SACTY_TEST_DSN="sacty:$password@tcp($mysql_address)/sacty_test?charset=utf8mb4"
  fi
  export SACTY_TEST_DSN
  cp "$dir/manager.yaml" "$dir/config.yaml"
  echo "database: {driver: $driver, dsn: 'env:SACTY_TEST_DSN'}" >>"$dir/config.yaml"

  phase='強制終了と引き継ぎ'
  task=$(quick -key trial)
  again=$(quick -key trial)
  [ "$again" = "$task" ] || fail '同じ依頼を二重に受け付けました'
  start_controller writer
  await running 0.1
  # Only one controller may work.
  refuse "$held" work -drain
  kill -KILL "$controller"
  wait "$controller" 2>/dev/null || :
  controller=""
  sacty -json show "$task" | check '強制終了の前に判断待ちまで進みました' '.task.state!="blocked"'
  # Nobody releases the lease. Another controller takes over by the clock of the database.
  start_controller standby
  # The synthetic agent asks a question. No other problem accepts an answer.
  await blocked 1 unsure
  # One author, one verification, three observers and one decision.
  check '引き継ぎで工程が重複したか、抜けています' '.task.runs==6 and (.actions|index("answer"))!=null' "$dir/new"

  # Lose more than one heartbeat, then answer through another connection.
  phase='データベースの停止と復帰'
  revision=$(jq -er .task.revision "$dir/new")
  paused=$run-$driver
  docker pause "$paused" >/dev/null
  sleep 12
  docker unpause "$paused" >/dev/null
  paused=""
  kill -0 "$controller" 2>/dev/null || fail 'データベースの停止で CLI が終了しました'
  sacty answer "$task" -rev "$revision" -note 'はい。0にします。' >/dev/null
  await ready 1
  kill -TERM "$controller"
  wait "$controller" 2>/dev/null || :
  controller=""
  sacty -json list | check '依頼が1件ではありません' 'length==1'
  sacty -json show "$task" >"$dir/new"
  check '引き継ぎ後の判断が検証済みの差分と一致しません' \
    '.task.checked==.task.candidate.digest and .judgment.verdict=="pass" and .task.runs==7' "$dir/new"

  # Change the agreement from a different process. Retain the approved
  # candidate and the prior answer, but require four new judgments of it.
  phase='条件の変更'
  candidate=$(jq -er .task.candidate.id "$dir/new")
  revision=$(jq -er .task.revision "$dir/new")
  revision=$(sacty -json accept "$task" -rev "$revision" | jq -er .revision)
  sacty amend "$task" -rev "$revision" -replace 1 -criterion '在庫2個から5個を出庫したときは0個' >/dev/null
  refuse "$not_ready" patch "$task"
  drain writer
  sacty -json show "$task" >"$dir/new"
  check '条件の変更後の再判定が不正です' --arg candidate "$candidate" \
    '.task.state=="ready" and .task.candidate.id==$candidate and .task.runs==11 and
    .task.amendments[0].before=="在庫不足は 0" and .task.decisions[-1].conditions_revision==.task.amendments[0].revision and
    .judgment.verdict=="pass"' "$dir/new"
  if grep -Fq "$password" "$dir/new"; then fail '依頼の記録に認証情報が含まれます'; fi
  sacty patch "$task" >"$dir/patch"
  test -s "$dir/patch" || fail '承認できる差分が空です'
  git -C "$dir/stock" apply --check - <"$dir/patch"

  phase='根拠の共有'
  research=$(create -title '在庫の計算を調べて')
  drain writer
  ref=$(sacty -json show "$research" | jq -er .artifact.ref)
  sacty -json artifact "$ref" | check '調査の原文がありません' '.source_text | contains("current - count")'
  child=$(create -from "$ref" -title 'エピックを起案して')
  drain standby
  sacty -json show "$child" | check '調査を引き継いだ起案が不正です' --arg ref "$ref" \
    '.task.state=="delivered" and .task.runs==1 and .artifact.from==[$ref] and .artifact.cited["@1"]==$ref and
    .artifact.content.epic.title!=null and .task.candidate==null'

  # The proposal uses the trial before the amendment and a separate investigation.
  # Check that the reader sees new evidence without rewriting the proposal.
  trial=$(jq -er '.task.outputs[0] | select(.kind=="trial") | .ref' "$dir/new")
  latest=$(jq -er '.task.outputs[1].ref' "$dir/new")
  sacty -json artifact "$trial" | check '以前の試作が当時の条件を保っていません' --arg candidate "$candidate" \
    '.trial.candidate==$candidate and .trial.status=="verified" and .trial.criteria==["在庫不足は 0"]'
  proposal=$(create -title '下限を0にする開発提案' -mode plan -from "$ref" -from "$trial")
  drain standby
  sacty -json show "$proposal" >"$dir/proposal"
  check '提案の根拠が不正です' --arg r "$ref" --arg t "$trial" --arg new "$latest" \
    '.task.state=="proposal" and .task.input.from==[$r,$t] and .task.candidate==null and
    [.task.proposal_evidence[].ref]==[$r,$t] and .task.proposal_evidence[1].criterion==1 and
    .source_changes[0].ref==$t and .source_changes[0].latest==$new and
    .source_changes[0].quotes[0].position=="same"' "$dir/proposal"
  before=$(jq -er .task.revision "$dir/proposal")
  revision=$(jq -er .task.revision "$dir/new")
  stop=$(sacty -json sharing "$trial" -mode stop -rev "$revision" | jq -er .revision)
  refuse "$outdated" sharing "$trial" -mode resume -rev "$revision"
  refuse "$stopped" approve "$proposal" -rev "$before"
  sacty -json show "$proposal" | check '停止した根拠を提案に示していません' --argjson rev "$before" \
    '(.source_warning // "")!="" and .task.revision==$rev and .task.state=="proposal"'
  sacty sharing "$trial" -mode resume -rev "$stop" >/dev/null
  sacty -json show "$proposal" | check '再開した根拠を提案に反映していません' --argjson rev "$before" \
    '(.source_warning // "")=="" and .task.revision==$rev and .task.runs==1'

  # The first decision asked a question. The same candidate then passed twice. A later rejection applies to
  # just one decision. The operator can still read the original evidence.
  phase='判断の撤回'
  sacty -json recall "$task" -ref decision-1 | check '過去の質問に操作が残っています' \
    '.entries[0].past and ((.entries[0].actions // [])|length)==0'
  revision=$(sacty -json recall "$task" -ref decision-2 -diff |
    jq -er 'select((.diff|length)>0 and .entries[0].past) | .revision')
  updated=$(sacty -json feedback "$task" -rev "$revision" -ref decision-2 -mode reject -reason '旧版に必要な検証が不足' |
    jq -er 'select(.outputs[0].withdrawn and (.outputs[1].withdrawn!=true)) | .revision')
  sacty -json recall "$task" -q '旧版に必要' | check '過去の判断への指摘を検索できません' \
    '.entries[0].ref=="decision-2" and .entries[0].notes[0].mode=="reject"'
  refuse "$objected" sharing "$trial" -mode resume -rev "$updated"
  sacty -json show "$proposal" | check '撤回した判断を提案に示していません' '(.source_warning // "")!=""'
  sacty patch "$task" | cmp - "$dir/patch"
  sacty -json feedback "$task" -rev "$updated" -ref decision-3 -mode reject -reason '確認待ち' |
    check '現在の判断への指摘が不正です' '.outputs[1].holds==["decision-3"] and .decisions[2].judgment.verdict=="pass"'
  refuse "$stopped" patch "$task"

  # Lift that hold, approve, and then send the version back. The demo author
  # has no other edit, so the same patch must earn a new judgment and wait for
  # a new approval.
  phase='差し戻しと再承認'
  revision=$(sacty -json feedback "$task" -rev "$((updated + 1))" -ref decision-3 -mode clear -reason '確認済み' | jq -er .revision)
  revision=$(sacty -json sharing "$latest" -mode resume -rev "$revision" | jq -er .revision)
  approval=$(sacty -json accept "$task" -rev "$revision" | jq -er 'select(.state=="approved") | .revision')
  direction='在庫ちょうどの出庫でも0になるか確かめる'
  sacty -json revise "$task" -rev "$approval" -note "$direction" >"$dir/revised"
  refuse "$outdated" revise "$task" -rev "$approval" -note "$direction"
  refuse "$not_ready" patch "$task"
  sacty -json show "$task" | check '差し戻しが記録と一致しません' --slurpfile sent "$dir/revised" --arg note "$direction" \
    '.task==$sent[0] and .task.state=="queued" and .task.guidance==$note'
  drain standby
  refuse "$outdated" accept "$task" -rev "$revision"
  # One author, three observers and one decision. The checks are not repeated.
  sacty -json show "$task" | check '差し戻し後の再判定が不正です' \
    --arg candidate "$candidate" --arg note "$direction" --argjson rev "$approval" \
    '.task.state=="ready" and (.actions|index("accept"))!=null and .judgment.verdict=="pass" and
    .task.runs==16 and .task.candidate.id==$candidate and (.task.decisions|length)==4 and
    .task.decisions[-1].candidate_id==$candidate and .task.decisions[-1].conditions_revision==.task.amendments[0].revision and
    [.task.sent_back[].revision]==[$rev+1] and
    ([.task.answers[]]|sort_by(.revision)|map(.answer))==["はい。0にします。",$note] and
    [.history[].kind|select(.=="revise" or .=="revise_unchanged")]==["revise","revise_unchanged"]'
  sacty patch "$task" | cmp - "$dir/patch"

  # A request keeps the settings of its intake. Once they are no longer
  # permitted, a restarted controller must not begin it.
  phase='許可の取り消し'
  revoked=$(quick)
  sed 's|checks: .*|checks: [[node, --test, test/stock.test.mjs]]|' "$dir/config.yaml" >"$dir/changed.yaml"
  mv "$dir/changed.yaml" "$dir/config.yaml"
  drain standby
  sacty -json show "$revoked" >"$dir/new"
  check '取り消した許可で依頼が進みました' \
    '.task.state=="blocked" and .task.problem.code=="revoked" and .task.runs==0' "$dir/new"
  revision=$(jq -er .task.revision "$dir/new")
  refuse "$not_now" accept "$revoked" -rev "$revision"

  for name in reader writer standby; do
    test ! -e "$dir/$name" || fail '共有データベースの利用時に手元の保存先を作りました'
  done
  echo "$driver: 引き継ぎ、停止と復帰、条件の変更、根拠の共有、差し戻し、許可の取り消し OK"
done
driver=""

kill -TERM "$manager"
wait "$manager" || fail 'Manager が正常に終了しません'
manager=""
left=$(docker ps -aq --filter "network=$network")
test -z "$left" || fail '作業用のコンテナが残っています'
if grep -Fq "$password" "$dir/log"; then fail 'プログラムの出力に認証情報が含まれます'; fi

# The interrupted measurement and the decision after it, on the same servers.
test_servers sacty_application_test apps packages/application
