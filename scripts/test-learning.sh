#!/bin/sh
# Hand results from one request to the next through the CLI: from an inspection
# to a delivered repair, and from a decision to a lesson for the shared rules.
# Whatever a request may not do has to be refused without storing anything. Run
# make demo-setup first. The agent is synthetic, the containers have no network,
# and nothing is pushed or published.
set -eu
umask 077
cd "$(dirname "$0")/.."
repo=.local/demo/stock
image=sacty-v2-demo:dev
not_now='現在の状態ではこの操作はできません'
not_ready='検証とレビューが完了した差分はありません'
no_basis='点検の基準を照合できません'
stopped='引き継ぎが停止中です'
no_lesson='共有できる試作に関連する失敗または総合判断の原文を選んでください'

fail() {
  echo "NG　$*" >&2
  exit 1
}
for tool in docker git jq node; do
  command -v "$tool" >/dev/null || fail "$tool が必要です。"
done
if [ ! -x bin/sacty-v2 ] || [ ! -d "$repo/.git" ]; then fail '先に make demo-setup を実行してください。'; fi

# No service, journal, login or Git worktree of the caller may take part. Docker
# keeps its own settings although HOME is replaced below.
for name in $(awk 'BEGIN { for (k in ENVIRON) if (k ~ /^SACTY_[A-Za-z0-9_]*$/) print k }'); do unset "$name"; done
unset GH_TOKEN GITHUB_TOKEN
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_COUNT=0 GIT_OPTIONAL_LOCKS=0
export DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"
export LEARNING_TEST_KEY=synthetic-offline-demo-value
docker image inspect "$image" >/dev/null 2>&1 ||
  fail "$image を確認できません。Docker を起動し、make demo-setup を実行してください。"

dir=$(mktemp -d "$PWD/.local/learning-XXXXXXXX")
config=$dir/demo.yaml
# Each call is a new process that opens the same journal again.
sacty() {
  HOME="$dir/home" bin/sacty-v2 -config "$config" -state "$dir/state" "$@"
}
settled() {
  sacty -json list | jq -e 'all(.[]; .active==null and
    (.state as $s | ["queued","running","cleaning","stopping"] | index($s))==null)' >/dev/null
}
# Only the journal knows which containers belong to this test. Keep it unless
# all of them are gone.
cleanup_learning() {
  status=$?
  trap - EXIT HUP INT TERM
  set +e
  config=$dir/demo.yaml
  if [ -d "$dir/state" ] && ! settled; then
    for left in $(sacty -json list | jq -r '.[].id'); do sacty cancel "$left" >/dev/null 2>&1; done
    sacty work -drain >/dev/null 2>&1
    if ! settled; then
      echo "実行環境の終了を確認できないため、記録を残しました。$dir" >&2
      exit 1
    fi
  fi
  rm -rf -- "$dir" || status=1
  exit "$status"
}
trap cleanup_learning EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

request() {
  sacty -json create "$@" >"$dir/created"
  id=$(jq -er 'select(.demo) | .id' "$dir/created") || fail '依頼がデモの実行先に登録されていません。'
}
look() { sacty -json show "$id" >"$dir/now"; }
revision() { jq -er .task.revision "$dir/now"; }
output() { jq -er '.task.outputs[-1].ref' "$dir/now"; }
expect() {
  message=$1
  shift
  if ! jq -e "$@" "$dir/now" >/dev/null; then
    jq '{state: .task.state, stage: .task.stage, problem: .task.problem, outputs: .task.outputs, actions}' "$dir/now" >&2
    fail "$message"
  fi
}
# Ends when only a person can continue.
drive() {
  if ! sacty work -drain >"$dir/worker.log" 2>&1; then
    cat "$dir/worker.log" >&2
    fail '進行プロセスが途中で停止しました。'
  fi
  look
}
# A refusal has to give the expected reason and release nothing. The whole
# journal stays the same, so neither a new request nor an intention is left.
refuse() {
  reason=$1
  shift
  sacty -json list >"$dir/before"
  if sacty "$@" >"$dir/released" 2>"$dir/refusal"; then fail "$1 が拒否されませんでした。"; fi
  if ! grep -Fq "$reason" "$dir/refusal"; then
    cat "$dir/refusal" >&2
    fail "$1 が想定と異なる理由で失敗しました。"
  fi
  [ ! -s "$dir/released" ] || fail "拒否した $1 が内容を出力しました。"
  sacty -json list >"$dir/after"
  cmp -s "$dir/before" "$dir/after" || fail "拒否した $1 が記録を変更しました。"
}
# The operator has removed the inspection, but not the check that it runs.
unregistered() {
  config=$dir/unregistered.yaml
  "$@"
  config=$dir/demo.yaml
}

# Nothing here may reach GitHub. Should it be tried, this stand-in records the
# call and fails before any connection.
mkdir -p "$dir/bin" "$dir/home"
cat >"$dir/bin/gh" <<'SH'
#!/bin/sh
echo "$*" >>"$(dirname "$0")/called"
exit 1
SH
chmod 700 "$dir/bin/gh"
export PATH="$dir/bin:$PATH" GH_CONFIG_DIR="$dir/home"

# The rules of the team can be read, but this layer accepts no proposal of a task.
git clone -q --bare --template= --no-local --branch main "$repo" "$dir/guides.git"
rules=$(git -C "$dir/guides.git" rev-parse refs/heads/main)
cat >"$dir/demo.yaml" <<YAML
version: 1
defaults: {context: stock, backend: local, timeout_seconds: 60}
projects:
  stock:
    path: ../demo/stock
    branch: main
    source_paths: [src, test]
    allowed_paths: [src/stock.mjs]
    checks:
      - [node, --test]
  inspected:
    path: ../demo/stock
    branch: main
    source_paths: [src, test]
    allowed_paths: [src/stock.mjs]
    checks:
      - [node, --test]
    inspections: [{check: 1, title: 在庫の既存テスト, scope: 出庫後の残数, impact: 誤った残数を案内します。}]
contexts:
  stock:
    layers: [../../examples/contexts/shared, ../../examples/contexts/stock]
    git:
      - {name: team, path: guides.git, ref: main, write: direct}
    stages:
      review: [../../examples/contexts/review]
providers:
  claude:
    auth: {mode: api-key, secret: "env:LEARNING_TEST_KEY"}
  codex:
    auth: {mode: api-key, secret: "env:LEARNING_TEST_KEY"}
backends:
  local: {kind: docker, image: "$image", network: none}
YAML
sed '/^    inspections:/d' "$dir/demo.yaml" >"$dir/unregistered.yaml"

echo '1/2　点検の結果から提案を作り、承認した修正だけを納品する'
criterion='出庫数が在庫を超えたときは0を表示する'
request -project inspected -mode inspect -title '出庫後の残数を点検'
inspection=$id
drive
expect '点検の結果が届きません。' '.task.state=="delivered" and .task.outputs[-1].kind=="inspect" and .task.candidate==null'
expect '点検の結果から開発の操作を選べます。' '.actions==["redirect"]'
report=$(output)
held=$(revision)
sacty -json artifact "$report" >"$dir/report"
jq -e '[.inspection.items[].status]==["difference"]' "$dir/report" >/dev/null || fail '点検が既知の違いを報告していません。'
refuse "$not_now" approve "$inspection"
refuse "$not_now" accept "$inspection"
refuse "$not_ready" patch "$inspection"
refuse '同じプロジェクトの保存済み成果を' create -project stock -mode plan -from "$report" -title '別の対象で直す' -criterion "$criterion"
unregistered refuse "$no_basis" create -project inspected -mode plan -from "$report" -title '基準のない修正' -criterion "$criterion"

request -project inspected -mode plan -from "$report" -title '点検で見つかった違いを直す' -criterion "$criterion"
repair=$id
drive
expect '点検に基づく提案が承認を待っていません。' '.task.state=="proposal" and .task.candidate==null and
  (.actions|index("approve"))!=null and (.actions|index("accept"))==null'
refuse "$not_now" accept "$repair"
refuse "$not_ready" patch "$repair"
unregistered refuse "$no_basis" approve "$repair"
held=$(sacty -json sharing "$report" -rev "$held" -mode stop | jq -er .revision)
refuse "$stopped" approve "$repair"
refuse "$stopped" create -project inspected -mode plan -from "$report" -title '停止中の点検を使う' -criterion "$criterion"
sacty sharing "$report" -rev "$held" -mode resume >/dev/null

sacty approve "$repair" -rev "$(revision)" >/dev/null
drive
expect '承認した修正の検証とレビューがそろいません。' '.task.state=="ready" and .judgment.verdict=="pass" and
  .task.checked==.task.candidate.digest and .task.candidate.paths==["src/stock.mjs"]'
expect '同じ点検で修正を確かめていません。' '[.task.checks[].exit]==[0] and (.task.checks[0].command[0]|startswith("点検 1"))'
unregistered refuse "$no_basis" accept "$repair"
sacty accept "$repair" -rev "$(revision)" >/dev/null
look
expect '修正を承認できません。' '.task.state=="approved"'
unregistered refuse "$no_basis" patch "$repair"
# What an inspection has found stays inside, even after the repair.
refuse "$no_lesson" learn "$repair" -rev "$(revision)" -ref decision-1

sacty patch "$repair" >"$dir/repair.patch"
git clone -q --template= --no-local --branch main "$repo" "$dir/repaired"
git -C "$dir/repaired" apply "$dir/repair.patch"
[ "$(git -C "$dir/repaired" status --porcelain)" = ' M src/stock.mjs' ] || fail 'パッチが対象外のファイルを変更しました。'
if ! (cd "$dir/repaired" && node --test) >"$dir/repaired.log" 2>&1; then
  cat "$dir/repaired.log" >&2
  fail 'パッチを当てた後のテストが失敗しました。'
fi

echo '2/2　調査を使った修正の判断から知識案を作り、許可のない提案を残さない'
request -project stock -mode research -title '在庫不足のときの残数を調べる'
drive
expect '調査の結果が届きません。' '.task.state=="delivered" and .task.outputs[-1].kind=="research"'
request -project stock -mode quick -from "$(output)" -title '残数の下限を決める' -criterion "$criterion"
change=$id
drive
expect '調査を使った修正がそろいません。' '.task.state=="ready" and .judgment.verdict=="pass"'
trial=$(output)
decided=$(revision)

sacty -json recall "$change" -q '通常の計算は変わりません' >"$dir/found"
jq -e '.unavailable==null and any(.entries[]; .ref=="decision-1")' "$dir/found" >/dev/null ||
  fail '保存した判断を検索できません。'
sacty -json recall "$change" -ref decision-1 >"$dir/found"
jq -e --arg trial "$trial" '.study_trial==$trial' "$dir/found" >/dev/null || fail '判断と試作が対応していません。'

sacty -json learn "$change" -rev "$decided" -ref decision-1 -key lesson >"$dir/created"
lesson=$(jq -er .id "$dir/created")
sacty -json learn "$change" -rev "$decided" -ref decision-1 -key lesson >"$dir/created"
[ "$(jq -er .id "$dir/created")" = "$lesson" ] || fail '同じ再送キーで別の依頼を作りました。'
id=$lesson
drive
expect '選んだ判断に基づく知識案が届きません。' --arg trial "$trial" '.task.state=="delivered" and
  .task.outputs[-1].kind=="research" and .task.candidate==null and .task.input.from==[$trial] and .task.study.ref=="decision-1"'
refuse "$not_now" approve "$lesson"

# The lesson itself is usable, so only the missing permission can stop it here.
propose() {
  refuse "$1" knowledge "$lesson" -rev "$(revision)" -layer team -name stock-boundary
}
propose 'GitHub にある層を選んでください'
decided=$(sacty -json feedback "$change" -rev "$decided" -ref decision-1 -mode reject -reason '条件の見落とし' | jq -er .revision)
propose "$stopped"
refuse "$stopped" create -project stock -mode research -from "$(output)" -title '取り消した判断の知識を使う'
refuse "$no_lesson" learn "$change" -rev "$decided" -ref decision-1

sacty -json list >"$dir/now"
jq -e 'length==5' "$dir/now" >/dev/null || fail '専用の保存先に想定外の依頼があります。'
[ "$(git -C "$dir/guides.git" rev-parse refs/heads/main)" = "$rules" ] || fail '規約のリポジトリが変わりました。'
[ ! -e "$dir/bin/called" ] || fail '公開用コマンドが呼び出されました。'
echo 'OK　点検からの修正、判断からの知識案、出典の停止、点検の基準の喪失、許可のない提案の拒否を確認しました。'
