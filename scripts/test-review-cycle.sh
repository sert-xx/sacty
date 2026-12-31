#!/bin/sh
# Follow two requests through the CLI, from the open question to an approved
# patch in a separate clone. Run make demo-setup first. The agent is synthetic,
# the containers have no network, and nothing is pushed or published.
set -eu
umask 077
cd "$(dirname "$0")/.."
repo=.local/demo/stock
image=sacty-v2-demo:dev
not_now='現在の状態ではこの操作はできません'
not_ready='検証とレビューが完了した差分はありません'
outdated='内容が更新されました。読み直してから、もう一度操作してください'

fail() {
  echo "NG　$*" >&2
  exit 1
}
for tool in docker git jq node; do
  command -v "$tool" >/dev/null || fail "$tool が必要です。"
done
if [ ! -x bin/sacty-v2 ] || [ ! -d "$repo/.git" ]; then fail '先に make demo-setup を実行してください。'; fi

# Neither a remote service, another journal nor the caller's Git worktree may
# take part. Docker keeps its own settings although HOME is replaced below.
for name in $(awk 'BEGIN { for (k in ENVIRON) if (k ~ /^SACTY_[A-Za-z0-9_]*$/) print k }'); do unset "$name"; done
unset GH_TOKEN GITHUB_TOKEN
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_COUNT=0 GIT_OPTIONAL_LOCKS=0
export DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"
export DEMO_API_KEY=synthetic-offline-demo-value
grep -Fq "image: $image" examples/sacty-v2.demo.yaml || fail "デモの設定が $image を使っていません。"
docker image inspect "$image" >/dev/null 2>&1 ||
  fail "$image を確認できません。Docker を起動し、make demo-setup を実行してください。"

worker=""
dir=$(mktemp -d "$PWD/.local/review-cycle-XXXXXXXX")
sacty() {
  HOME="$dir/home" bin/sacty-v2 -config "$dir/demo.yaml" -state "$dir/state" "$@"
}
# Start the program itself, not the function above. A signal has to reach it.
start_worker() {
  HOME="$dir/home" bin/sacty-v2 -config "$dir/demo.yaml" -state "$dir/state" work -drain >"$dir/worker.log" 2>&1 &
  worker=$!
}
stop_worker() {
  if [ -n "$worker" ]; then
    kill -TERM "$worker" 2>/dev/null || :
    wait "$worker" 2>/dev/null || :
    worker=""
  fi
}
# Only the journal knows which containers belong to this test. After an early
# failure, cancel the tasks and wait for their removal before deleting it.
settle() {
  [ -d "$dir/state" ] || return 0
  n=0
  while sacty -json list >"$dir/left"; do
    if jq -e 'all(.[]; .active==null and (.state as $s | ["queued","running","cleaning","stopping"] | index($s))==null)' \
      "$dir/left" >/dev/null; then return 0; fi
    n=$((n+1))
    [ "$n" -le 60 ] || return 1
    for left in $(jq -r '.[].id' "$dir/left"); do sacty cancel "$left" >/dev/null 2>&1 || :; done
    if [ -z "$worker" ]; then start_worker; fi
    sleep 1
  done
  return 1
}
cleanup_review_cycle() {
  status=$?
  trap - EXIT HUP INT TERM
  set +e
  stop_worker
  if settle; then
    stop_worker
    rm -rf -- "$dir" || status=1
  else
    stop_worker
    echo "実行環境の終了を確認できないため、記録を残しました。$dir" >&2
    [ "$status" -ne 0 ] || status=1
  fi
  exit "$status"
}
trap cleanup_review_cycle EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

fingerprint() {
  find "$1" | LC_ALL=C sort
  find "$1" -type f -exec cksum {} + | LC_ALL=C sort
}
look() { sacty -json show "$id" >"$dir/now"; }
expect() {
  message=$1
  shift
  if ! jq -e "$@" "$dir/now" >/dev/null; then
    jq '{state: .task.state, stage: .task.stage, problem: .task.problem, runs: .task.runs, actions}' "$dir/now" >&2
    fail "$message"
  fi
}
# Each call is a new controller process on the same journal. It ends when only
# a person can continue.
drive() {
  start_worker
  n=0
  while kill -0 "$worker" 2>/dev/null; do
    n=$((n+1))
    [ "$n" -le 300 ] || fail '処理が時間内に終わりません。'
    sleep 1
  done
  code=0
  wait "$worker" || code=$?
  worker=""
  if [ "$code" -ne 0 ]; then
    cat "$dir/worker.log" >&2
    fail "進行プロセスが終了コード $code で停止しました。"
  fi
  look
}
restart() {
  cp "$dir/now" "$dir/before"
  drive
  cmp -s "$dir/before" "$dir/now" || fail '再起動の前後で依頼の記録が変わりました。'
}
request() {
  sacty -json create -project stock -mode quick -title "$1" -criterion '在庫不足時は0を表示する' >"$dir/created"
  id=$(jq -er 'select(.demo and .github=="example/stock") | .id' "$dir/created") ||
    fail '依頼がデモの実行先と模擬の公開先に登録されていません。'
}
# Act on the version that was last displayed, as a person would.
act() {
  kind=$1
  shift
  sacty "$kind" "$id" -rev "$(jq -er .task.revision "$dir/now")" "$@" >/dev/null
  look
}
# A refusal has to give the expected reason, release nothing and leave the task
# exactly as it was. Any other error would hide a missing guard, so the reason is
# compared as a whole line. A part of it could also belong to another failure.
refuse() {
  reason=$1
  shift
  sacty -json show "$id" >"$dir/before"
  if sacty "$@" >"$dir/released" 2>"$dir/refusal"; then fail "$1 が拒否されませんでした。"; fi
  if ! grep -Fqx "sacty-v2: $reason" "$dir/refusal"; then
    cat "$dir/refusal" >&2
    fail "$1 が想定と異なる理由で失敗しました。"
  fi
  [ ! -s "$dir/released" ] || fail "拒否した $1 が内容を出力しました。"
  sacty -json show "$id" >"$dir/after"
  cmp -s "$dir/before" "$dir/after" || fail "拒否した $1 が依頼を変更しました。"
}
# Try the approved patch in a clone of its own. The same tests must fail there
# before the patch, or their success afterwards would prove nothing.
deliver() {
  clone=$dir/$1
  sacty patch "$id" >"$clone.patch"
  git clone -q --template= --no-local --branch main "$repo" "$clone"
  [ "$(git -C "$clone" rev-parse HEAD)" = "$(jq -er .task.base "$dir/now")" ] || fail '依頼の基準とクローンの版が異なります。'
  if (cd "$clone" && node --test) >"$clone.log" 2>&1; then fail '変更前のテストが失敗しません。'; fi
  git -C "$clone" apply --check "$clone.patch"
  git -C "$clone" apply "$clone.patch"
  [ "$(git -C "$clone" status --porcelain)" = ' M src/stock.mjs' ] || fail 'パッチが対象外のファイルを変更しました。'
  if ! (cd "$clone" && node --test) >"$clone.log" 2>&1; then
    cat "$clone.log" >&2
    fail 'パッチを当てた後のテストが失敗しました。'
  fi
  # A shortage shows 0. A stock that was already negative keeps its calculation.
  (cd "$clone" && node --input-type=module -e '
    import assert from "node:assert/strict";
    import { remaining } from "./src/stock.mjs";
    assert.equal(remaining(2, 5), 0);
    assert.equal(remaining(9, 4), 5);
    assert.equal(remaining(-1, 0), -1);
    assert.equal(remaining(-1, 2), -3);
  ') || fail '回答した計算になっていません。'
}

# With a destination the CLI offers publishing after an approval. Should it ever
# try, this stand-in records the call and fails before any connection.
mkdir -p "$dir/bin" "$dir/home/.sacty"
sed -e 's|^    path: \.\./\.local/demo/stock$|    github: example/stock\
    path: ../demo/stock|' -e 's|\./contexts/|../../examples/contexts/|g' examples/sacty-v2.demo.yaml >"$dir/demo.yaml"
cat >"$dir/bin/gh" <<'SH'
#!/bin/sh
echo "$*" >>"$(dirname "$0")/called"
exit 1
SH
chmod 700 "$dir/bin/gh"
export PATH="$dir/bin:$PATH" GH_CONFIG_DIR="$dir/home"
[ "$(command -v gh)" = "$dir/bin/gh" ] || fail '公開用コマンドを差し替えられません。'

# Settings of another environment must not reach the demo. All values are
# synthetic and unusable, and env -i keeps the real ones out. Recorders replace
# the program and Docker, so a leak is found without any connection.
lab=$dir/lab
mkdir -p "$lab/scripts" "$lab/bin" "$lab/tools"
cp scripts/demo.sh "$lab/scripts/"
ln -s "$PWD/examples" "$lab/examples"
cat >"$lab/bin/sacty-v2" <<'SH'
#!/bin/sh
env >seen
echo "$*" >called
SH
cat >"$lab/tools/docker" <<'SH'
#!/bin/sh
echo "${DOCKER_HOST:-unix:///synthetic.sock}"
SH
chmod 700 "$lab/bin/sacty-v2" "$lab/tools/docker"
demo_with() {
  rm -f "$lab/seen" "$lab/called"
  env -i PATH="$lab/tools:$PATH" DOCKER_CONFIG=/synthetic/docker "$@" sh "$lab/scripts/demo.sh" list 2>"$lab/log"
}
set --
for name in SACTY_CONFIG SACTY_PROJECTS_JSON SACTY_PRICING_FILE SACTY_PRICING_JSON SACTY_ADDED_LATER \
  SACTY_V2_STATE SACTY_V2_SETTINGS SACTY_V2_DB_DRIVER SACTY_V2_DSN_REF SACTY_V2_SERVER SACTY_V2_ACCESS_REF \
  SACTY_V2_ADMIN_REF SACTY_V2_IDENTITY_REF SACTY_V2_LISTEN SACTY_V2_PUBLIC_ORIGIN DEMO_API_KEY \
  HOME XDG_CONFIG_HOME GH_TOKEN GITHUB_TOKEN GH_CONFIG_DIR KUBECONFIG AWS_PROFILE HTTPS_PROXY OP_SERVICE_ACCOUNT_TOKEN; do
  set -- "$@" "$name=/caller.invalid/$name"
done
if ! demo_with "$@"; then
  cat "$lab/log" >&2
  fail '隔離した環境でデモを起動できません。'
fi
leaked=$(sed -n -e 's/=.*caller\.invalid.*//p' -e 's/^\(SACTY_[^=]*\)=.*/\1/p' "$lab/seen")
[ -z "$leaked" ] || fail "呼び出し元の環境変数がデモに渡りました。$leaked"
[ "$(cat "$lab/called")" = '-config examples/sacty-v2.demo.yaml -state .local/demo/sacty-v2 list' ] ||
  fail 'デモが専用の設定と保存先を使っていません。'
if demo_with DOCKER_HOST=ssh://caller.invalid || [ -e "$lab/called" ]; then fail '手元以外の Docker でデモを起動しました。'; fi

# A review must refuse the data folders of this product before reading a PR.
node --input-type=module -e '
  import assert from "node:assert/strict";
  import { reviewPR } from "./docker/review/github.mjs";
  const url = "https://github.com/example/stock/pull/1";
  const read = () => { throw new Error("reached"); };
  const refused = (path, message) => assert.rejects(reviewPR({ url, include: [path], read }), { message });
  for (const path of [".git/config", ".kouba/a.md", ".sacty/a.yaml", "app/.Sacty-V2/a.md"])
    await refused(path, "unsupported_path");
  await refused("docs/.sacty-notes/a.md", "reached");
' || fail 'レビューの入力から予約名を除外できません。'

fingerprint "$repo" >"$dir/repo.before"

# Another product's data, even when named by mistake, must stay untouched.
legacy=$dir/home/.sacty
printf 'SQLite format 3\000synthetic journal of an earlier version\n' >"$legacy/sacty.db"
fingerprint "$legacy" >"$dir/legacy.before"
if sacty -state "$legacy" list >/dev/null 2>"$dir/refusal"; then fail '旧版の保存先を開きました。'; fi
grep -Fq 'この版が作成したと確認できないデータ' "$dir/refusal" || fail '旧版の保存先を想定した理由で拒否していません。'

echo '1/2　質問への回答で修正し、承認後の指摘で承認をやり直す'
request '負の在庫の計算を残す'
drive
expect '確認が必要な状態で止まりません。' '.task.state=="blocked" and .task.problem.code=="unsure" and
  .judgment.verdict=="unsure" and (.judgment.action|startswith("元の在庫が負の場合も")) and (.actions|index("answer"))!=null'
refuse "$not_now" accept "$id"
refuse "$not_now" publish "$id"
refuse "$not_ready" patch "$id"
restart
first=$(jq -er .task.candidate.digest "$dir/now")
act answer -note 'いいえ。元の在庫が負なら、これまでの計算を残してください。'
drive
expect '回答に沿った修正、テスト、レビューがそろいません。' --arg first "$first" '.task.state=="ready" and .judgment.verdict=="pass" and
  .task.candidate.digest!=$first and .task.checked==.task.candidate.digest and .task.reworks==1 and
  (.task.checks|length)>0 and all(.task.checks[]; .exit==0) and
  (.task.reports|keys)==["acceptance","maintenance","scope"] and
  [.task.decisions[].judgment.verdict]==["unsure","change","pass"]'
expect '承認前に公開を選べます。' '(.actions|index("accept"))!=null and (.actions|index("publish"))==null'
refuse "$not_now" publish "$id"
verified=$(jq -er .task.revision "$dir/now")
act accept
expect '承認後に公開を選べません。' '.task.state=="approved" and (.actions|index("publish"))!=null'
refuse "$outdated" publish "$id" -rev "$verified"
refuse "$outdated" accept "$id" -rev "$verified"
sacty patch "$id" >"$dir/approved.patch"
candidate=$(jq -er .task.candidate.id "$dir/now")

act revise -note '在庫と出庫数が同じ場合も0になるか確認してください。'
expect '指摘しても承認が残っています。' '.task.state=="queued" and (.actions|index("publish"))==null and (.actions|index("accept"))==null'
refuse "$not_now" publish "$id"
refuse "$not_now" accept "$id"
refuse "$not_ready" patch "$id"
drive
# The synthetic author has no further edit. The same version still needs new
# reviews, a new decision and a new approval.
expect '指摘後の再レビューがそろいません。' --arg candidate "$candidate" '.task.state=="ready" and .judgment.verdict=="pass" and
  .task.candidate.id==$candidate and .task.decisions[-1].candidate_id==$candidate and (.task.decisions|length)==4 and
  (.task.sent_back|length)==1 and (.actions|index("publish"))==null'
refuse "$not_now" publish "$id"
refuse "$outdated" accept "$id" -rev "$verified"
act accept
expect '再承認できません。' '.task.state=="approved" and (.actions|index("publish"))!=null'

# The same change has passed twice. A rejection of the earlier pass concerns the
# approved version as well, and to resume one of the trials resumes both.
act feedback -ref decision-3 -mode reject -reason '同じ差分の以前の判断に誤りがあるため'
expect '以前の判断を不採用にしても、同じ差分が使えます。' '.task.state=="ready" and (.task.outputs|length)==2 and
  all(.task.outputs[]; .withdrawn==true) and (.actions|index("publish"))==null and (.actions|index("accept"))==null'
refuse "$not_now" publish "$id"
act feedback -ref decision-3 -mode clear -reason '前提に誤りがないと確かめたため'
sacty sharing "$(jq -er '.task.outputs[0].ref' "$dir/now")" -rev "$(jq -er .task.revision "$dir/now")" -mode resume >/dev/null
look
expect '同じ差分の試作がそろって再開しません。' '.task.state=="ready" and all(.task.outputs[]; .withdrawn!=true) and
  (.actions|index("publish"))==null and (.actions|index("accept"))!=null'
act accept
expect '再開した版を承認し直せません。' '.task.state=="approved" and (.actions|index("publish"))!=null'
restart
deliver answered
cmp -s "$dir/approved.patch" "$dir/answered.patch" || fail '同じ版のパッチが変わりました。'

echo '2/2　利用者の差し戻しで差分を変更し、承認する'
request '負の在庫の扱いを差し戻しで決める'
drive
expect '確認が必要な状態で止まりません。' '.task.state=="blocked" and .task.problem.code=="unsure" and (.actions|index("revise"))!=null'
first=$(jq -er .task.candidate.digest "$dir/now")
act revise -note 'いいえ。負の在庫は元の計算を残してください。'
expect '差し戻しを受け付けていません。' '.task.state=="queued"'
refuse "$not_ready" patch "$id"
drive
expect '差し戻しで差分が変わりません。' --arg first "$first" '.task.state=="ready" and .judgment.verdict=="pass" and
  .task.candidate.digest!=$first and .task.sent_back[0].digest==$first and .revised.changed==["src/stock.mjs"] and
  .task.checked==.task.candidate.digest and (.task.checks|length)>0 and all(.task.checks[]; .exit==0) and
  .task.reworks==0 and [.task.decisions[].judgment.verdict]==["unsure","pass"]'
refuse "$not_now" publish "$id"
act accept
expect '差し戻し後の版を承認できません。' '.task.state=="approved" and (.actions|index("publish"))!=null'

# A rejection ends the approval. Permitting the use again does not bring it back.
ruling=decision-$(jq -er '.task.decisions|length' "$dir/now")
act feedback -ref "$ruling" -mode reject -reason '表示の前提を確かめ直すため'
expect '不採用にしても承認が残っています。' '.task.state=="ready" and .task.outputs[-1].withdrawn==true and
  (.actions|index("publish"))==null and (.actions|index("accept"))==null'
refuse "$not_now" publish "$id"
act feedback -ref "$ruling" -mode clear -reason '前提に誤りがないと確かめたため'
sacty sharing "$(jq -er '.task.outputs[-1].ref' "$dir/now")" -rev "$(jq -er .task.revision "$dir/now")" -mode resume >/dev/null
look
expect '不採用の解除で承認が戻りました。' '.task.state=="ready" and (.actions|index("publish"))==null and (.actions|index("accept"))!=null'
refuse "$not_now" publish "$id"
act accept
expect '解除した版を承認し直せません。' '.task.state=="approved" and (.actions|index("publish"))!=null'
deliver revised

sacty -json list >"$dir/now"
jq -e 'length==2 and all(.[]; .state=="approved" and .active==null)' "$dir/now" >/dev/null || fail '専用の保存先に想定外の依頼があります。'
[ ! -e "$dir/bin/called" ] || fail '公開用コマンドが呼び出されました。'
[ ! -e "$dir/home/.sacty-v2" ] || fail '既定の保存先が作られました。'
fingerprint "$repo" >"$dir/repo.after"
cmp -s "$dir/repo.before" "$dir/repo.after" || fail 'デモ元のリポジトリが変わりました。'
fingerprint "$legacy" >"$dir/legacy.after"
cmp -s "$dir/legacy.before" "$dir/legacy.after" || fail '旧版の保存先が変わりました。'
echo 'OK　質問、修正、テスト、レビュー、承認、指摘、不採用と解除、再承認、パッチ適用、再起動、公開前の拒否を確認しました。'
