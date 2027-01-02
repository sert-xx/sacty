# v1.31.0 から分岐したフォークを v2 に移す

Sacty 本体を改変している人と、移植を担当する Codex 向けです。フォークで必要な振る舞いを v2.0.1 に移し、元のフォークに対してレビューできる PR にします。設定だけを移す場合は、[Git に置く定義の変換](convert-v1.md)と[ローカルの登録の移行](migrate-v1.md)を使います。

v1 の daemon にまとまっていた責務は、v2 では複数のアプリと共有パッケージに分かれています。上流の新旧でファイル同士を対応させる前に、まずフォークで変わったことを特定します。最初に上流をフォークへマージすると、旧版のファイルだけが衝突せずに残る場合があります。

1. [比較する版を決める](#1-比較する版を決める)
2. [独自変更を棚卸しする](#2-独自変更を棚卸しする)
3. [v2 の責務と移植先を調べる](#3-v2-の責務と移植先を調べる)
4. [設定とデータの移行を分ける](#4-設定とデータの移行を分ける)
5. [機能単位で移植して検証する](#5-機能単位で移植して検証する)
6. [フォークへ渡す差分を確定する](#6-フォークへ渡す差分を確定する)
7. [Codex に渡す指示の例](#7-codex-に渡す指示の例)

## 1. 比較する版を決める

| 記号 | 対象 | 何を比較するか |
|---|---|---|
| B | 上流の `v1.31.0` | 独自変更を測る基点 |
| F | 移行対象のフォークの先端 | B → F が調査対象。分岐後に取り込んだ上流の修正も含む |
| U | 上流の `v2.0.1` | B → U が上流の作り替え。U 自体を新しい土台にする |
| P | U に必要な振る舞いを移した先端 | U → P が今回追加した独自機能だけのレビュー範囲 |
| H | フォークへ渡すコミット | F → H が実際の導入差分。P と H のファイルは一致させる |

### 準備

フォーク本体の Git クローンで行います。配布用アーカイブには履歴がありません。Git、Node.js、npm と Make の要件は [README](../README.md) にあります。対象フォークの開発規約とレビュー権限も確認してください。新しい作業ディレクトリを用意し、調査記録はソースツリーの外に保存します。以下のコマンドは bash で実行します。エラーが出たらその時点で中断します。

次の例は `origin` が対象フォーク、統合先が `main` の場合です。`ISSUE` を実際の作業番号に置き換え、`LAB` にはまだ存在しない場所を選びます。対象リモートはあらかじめ手元で確認し、URL に認証情報を書かないでください。

```sh
set -eu
set -o pipefail
umask 077
ISSUE=314
TARGET=main
UPSTREAM=https://github.com/sert-xx/sacty.git
LAB="$HOME/sacty-migration-$ISSUE"
git status --short --branch
test "$(git rev-parse --is-shallow-repository)" = false
mkdir "$LAB"
git status --porcelain > "$LAB/original-status.txt"
git fetch --no-tags origin "refs/heads/$TARGET"
F=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
git fetch --no-tags "$UPSTREAM" refs/tags/v1.31.0
B=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
test "$B" = 5866ed7630616713539c4555ccb4b16f63fca3b8
git fetch --no-tags "$UPSTREAM" refs/tags/v2.0.1
U=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
printf 'ISSUE=%s\nTARGET=%s\nLAB=%s\nB=%s\nF=%s\nU=%s\n' \
  "$ISSUE" "$TARGET" "$LAB" "$B" "$F" "$U" > "$LAB/revisions"
cat "$LAB/revisions"
git merge-base --is-ancestor "$B" "$F"
git merge-base --is-ancestor "$B" "$U"
```

- `FETCH_HEAD` は次の fetch で変わるので、取得のたびにコミット ID を記録します。手元にある同名のタグは使いません。途中から再開する場合は、記録した ID を照合して変数に戻し、取得やブランチ作成を繰り返さないでください。
- 未コミットの作業は元の持ち主に残します。`stash`、`reset`、`clean` は使わず、元のツリーには書き込みません。上の F はリモートにある履歴だけです。未送信の変更も必要なら、その範囲を確認し、別の調査対象として記録します。浅いクローンは完全な履歴を用意してから進めます。
- 祖先の検査に失敗した場合は、別の版からの分岐、履歴の圧縮、ソースの再取り込みを疑います。`git merge-base --all "$B" "$F"` と分岐時の記録を照合します。履歴を作り直したフォークなら、取り込み直後のコミットと B を `git diff --quiet` で比較します。内容が異なり出自も不明なら、基点と差分の帰属を確認するまで移植対象を確定しません。履歴の異なるものを強制的には結合しません。
- U が既に F の祖先なら、既存の v2 移植結果を U → F で点検します。この場合は以下の初回移植用の履歴結合は不要です。

### 別のシェルで再開する場合と作業ツリーの確認

次の準備をここで一度行います。Codex がコマンドごとに新しいシェルを使う場合は、以降の各ブロックの先頭にこの準備を付けて、必ず元のフォークのルートから実行します。`LAB` は記録した絶対パスに合わせてください。記録ファイルをシェルスクリプトとして読み込まず、必要な値だけを取り出します。

```sh
set -eu
set -o pipefail
umask 077
LAB="$HOME/sacty-migration-314"
test -f "$LAB/revisions"
ISSUE=$(sed -n 's/^ISSUE=//p' "$LAB/revisions")
TARGET=$(sed -n 's/^TARGET=//p' "$LAB/revisions")
B=$(sed -n 's/^B=//p' "$LAB/revisions")
F=$(sed -n 's/^F=//p' "$LAB/revisions")
U=$(sed -n 's/^U=//p' "$LAB/revisions")
test -n "$ISSUE"
git check-ref-format "refs/heads/$TARGET"
test "$B" = 5866ed7630616713539c4555ccb4b16f63fca3b8
git merge-base --is-ancestor "$B" "$F"
git merge-base --is-ancestor "$B" "$U"
require_clean() {
  local state
  state=$(git -C "$1" status --porcelain) || return 1
  test -z "$state"
}
```

`revisions` に記録したリポジトリの版、`git worktree list` の作業先と、実行中の場所を照合してください。`require_clean` は Git 自体が失敗した場合にも中断するための確認です。既に終えた工程を再実行して出力を上書きしないでください。

## 2. 独自変更を棚卸しする

### まず名前、次に振る舞いを調べる

```sh
git diff --no-renames --name-only -z "$B" "$F" > "$LAB/paths.z"
git diff --no-renames --name-status "$B" "$F" > "$LAB/changes.txt"
git log --topo-order --format='%H %P' "$B..$F" > "$LAB/history.txt"
git log --first-parent --format='%H %P' "$B..$F" > "$LAB/integrations.txt"
git ls-tree --name-only "${U}:apps"
git ls-tree --name-only "${U}:packages"
```

`paths.z` は NUL 区切りの全パスです。改名の旧名と新名も別々に数えます。`changes.txt` は人が読む一覧です。ファイル名から確認し、秘密鍵、環境変数ファイル、実データ、認証設定、生成されたログを開いたり、モデルに渡したりしないでください。機密の可能性があるファイルは管理者に用途だけ確認します。以後の内容調査は閲覧可能と確認したパスに絞ります。

例えば CLI の拡張を調べる場合は次のように追います。

```sh
git diff --no-ext-diff --no-textconv -M --name-status "$B" "$F" -- packages/cli/src docs/user
git diff --no-ext-diff --no-textconv "$B" "$F" -- packages/cli/src/index.ts
git log --follow --format='%h %s' "$B..$F" -- packages/cli/src/index.ts
git grep -n -e 'values.version' "$F" -- packages/cli/src/index.ts || test $? -eq 1
git grep -n -e 'productVersion' "$U" -- apps/cli/src apps/cli/tests || test $? -eq 1
```

- 2 点の差分から最終的に残った変更を拾います。`--first-parent` は統合の順序を知る補助です。取り込んだブランチ内の変更、マージ時だけの修正、取り消された変更を区別するには、全履歴と両親からの差分も確認します。既に取り消された機能を再実装しないでください。
- 改名の検出は推測です。大規模な変更で Git が改名検出を省いた場合も、`--no-renames` の全パスを基準にし、機能ごとに範囲を絞って確認します。削除も「表示しない」「外部へ送らない」といった要件かもしれません。テスト、翻訳、設定例、CI、イメージ、デプロイ定義、ライセンスも対象にします。ロックファイルは依存変更の理由と対応付けます。
- F に上流の修正が混ざるなら、取り込み元のコミットと同じ振る舞いが U にあるか調べます。B → U 全体を独自変更として扱うと、不要な再実装が増えます。
- 同じ名前が U に見つからない場合は、操作名、HTTP 経路、保存項目、エラー、利用者が見る結果の順に検索します。呼び出し元、同じ責務を持つ隣の処理、そのテストを一組で読んでください。

### 変更していなくても利用中の機能を確認する

B と F が同じファイルでも、U で動作がなくなる場合があります。実際の運用手順、許可された設定例、起動コマンド、連携先、運用担当の回答から「未変更で利用中」の行も台帳に加えます。特に通知、Org 登録、既定スキル、MCP、Compose、常駐処理を [移行対象外の項目](coexist-v1.md#まだ移せないもの) と [規約の違い](git-project.md#v1310-の規約との違い) に照合します。利用実態を確認できないものは「要確認」とし、差分に現れないことを根拠に廃止しません。

### 移植台帳

`$LAB` に、パスと機能 ID の対応表、次の列を持つ機能ごとの台帳を作ります。パスと機能は多対多です。差分が大きくても機能ごとの説明は短くし、根拠を別に参照できるようにします。

| ID | F の根拠と受け入れ条件 | U での確認 | 判断と移植先 | 検証・状態 |
|---|---|---|---|---|
| CLI-1 | 例。`packages/cli/src/index.ts` と連携手順。`--version --json` で版だけを含む JSON オブジェクトを 1 行返す | `apps/cli/src/program.ts` は通常の版表示を返す | 移植。CLI の表示分岐だけを追加 | 通常表示、設定なし、標準出力、終了値を確認 |
| OPS-1 | 例。独自スクリプトで作業イメージを選択 | `repositories.yaml` と運用設定で同じ対象を選べるか | 同じなら設定で代替 | 対象あり・なしと不許可のイメージを確認 |
| DOC-1 | 例。使わない Compose の案内を削除 | v2 にその起動経路がない | 上流で充足 | 旧コマンドへの誘導がないことを確認 |

各行に根拠となるコミット、元のパスとテスト、利用者、機能要件と非機能要件、変更してはいけない動作、移植後のパスと検証結果を記録します。判断は「上流で充足」「設定で代替」「移植」「廃止」「要確認」のいずれかです。廃止には合意と理由が必要です。推測による機能追加や削除はせず、判断が必要なら選択肢、影響、決める人、回答まで止める範囲をまとめます。

`paths.z` の各パスを必ず台帳に対応付け、未分類数を数えます。「上流で充足」もテストや挙動の根拠が必要です。調査中は無関係な作業を進められますが、未分類・未解決が残る間は最終統合に進みません。

例えば `$LAB/paths.json` を `{"packages/cli/src/index.ts":["CLI-1"]}` のように「元のパス → 機能 ID の配列」で作ると、次の検査で漏れと転記ミスを見つけられます。改名の両側にも ID を付けます。この検査では機能の同等性、ID の妥当性、未変更で利用中の機能は判定できないため、別途レビューします。

```sh
node - "$LAB" <<'JS'
const fs = require('node:fs')
const dir = process.argv[2]
const paths = new Set(fs.readFileSync(dir + '/paths.z', 'utf8').split('\0').filter(Boolean))
const assigned = JSON.parse(fs.readFileSync(dir + '/paths.json', 'utf8'))
const missing = [...paths].filter(p => !Object.hasOwn(assigned, p) ||
  !Array.isArray(assigned[p]) || !assigned[p].some(id => typeof id === 'string' && id.trim()))
const unknown = Object.keys(assigned).filter(p => !paths.has(p))
console.log({ total: paths.size, missing, unknown })
if (missing.length || unknown.length) process.exitCode = 1
JS
```

## 3. v2 の責務と移植先を調べる

より詳しい依存関係と状態遷移は [アーキテクチャ](architecture.md) にあります。パスはソースのルートを基準にしています。まず 1 件の依頼を端から端まで追い、それから独自の振る舞いが本当に必要な境界だけを変えます。

### 1 件の開発依頼を追う

1. 入力をたどる。画面は `apps/web/src/features/create/` から `apps/web/src/lib/api.ts`、HTTP は `apps/control/src/http/routes.ts` と `bodies.ts`、CLI は `apps/cli/src/program.ts` の `runProgram` が入口です。CLI は手元のサービスを直接使う経路と `apps/cli/src/remote/` の経路を持ちます。
2. 受付をたどる。`packages/application/src/factory.ts` の `createService` から `intake/open.ts` の `openRequest`、`intake/pin.ts` の `fixSettings` を確認します。誰が依頼し、どのソース、規約、実行条件を採用したかを確認します。受付後に許可が消えた場合の扱いは `permission.ts` です。
3. 進行をたどる。`packages/application/src/engine/step.ts` の `step` は一度に一つまで状態の変化を保存します。同じディレクトリの `reserve.ts`、`collect.ts`、`cleanup.ts` で予約、結果の採用、後片付けを追います。通信の失敗と作業そのものの失敗を区別してください。
4. 判断をたどる。実装、検証、観測、総合判断は `engine/`、条件の規則は `packages/domain/src/task/judgment.ts` と `policy/` にあります。同じ版に対する証拠だけを採用します。人が取れる操作は `task/actions.ts`、実行は `packages/application/src/decisions/` です。
5. 納品をたどる。GitHub の開発依頼では、対象と許可が揃えば人の承認前にドラフト PR を作成します。[PR 作成後の自動レビュー](guide.md#pr-を作った後の自動レビュー)、指摘による修正、再検証、対象のマージ確認まで追います。GitHub 上の Approve だけで完了させません。パッチで受け取る依頼と、別の人の PR をレビューする依頼は異なる経路です。

### v1 の変更から移植先を引く

表の左列で `D/` は `v1.31.0` の `apps/daemon/src/` を表します。右列は v2 で最初に読むパスです。1 対 1 のファイル置換表ではありません。

| v1 の主な手掛かり | v2 の移植先・調べること |
|---|---|
| `packages/cli/src/index.ts`、`launch.ts`、`up-env.ts`、`apps/desktop/` | `apps/cli/src/{program,launch,usage}.ts` と `apps/control/src/startup/`。ローカル起動は `sacty up`。旧デスクトップ固有の配布、常駐、通知の要否は別々に判断 |
| `apps/web/src/app/`、`components/`、`i18n/` | `apps/web/src/features/` の機能別 UI、`components/`、`lib/locale.ts`。表示・操作・日英の文言を確認。利用可能な操作を画面だけで判定しない |
| `D/server.ts`、`D/main.ts` | `apps/control/src/http/`、`identity.ts`、`packages/contracts/src/task/{input,http,detail}.ts`。経路、本文、返却値、作成者、権限、CLI の対応を一緒に確認 |
| `D/service.ts`、`D/worker.ts`、`packages/core/src/{events,projection}.ts` | `packages/application/src/{intake,engine,decisions}/`、`packages/domain/src/task/`、`packages/contracts/src/task/`。進行の副作用と純粋な判断を分ける |
| `D/projects.ts`、`D/settings.ts`、`D/config.ts` | `packages/config/src/{registry,project-sheet,project-export}.ts`、`load/`、`packages/integrations/src/definitions/`。Git のプロジェクト定義と運用者の許可を区別 |
| `D/context.ts`、`D/context-mcp.ts`、`D/default-skills.test.ts`、`apps/daemon/default-context/` | `packages/config/src/sacty-v1/`、`packages/config/src/default-context.ts`、`packages/integrations/src/{contextgit,contextlayers}/`。取得、継承、保護、除外、不採用理由を確認 |
| `D/orchestrator-sessions.ts`、`D/agent-sessions.ts`、`D/prompts.ts` | `packages/application/src/engine/{plan,input,consultation,judgment}.ts` と `apps/runtime/src/{prompt,invocation}/`。渡す入力、工程の責務、結果の検査を分ける |
| `D/agents/{docker,invocation,tiers}.ts`、`D/image.ts`、`D/shared-compose.ts` | `packages/execution/src/{backend,docker,kubernetes,cli}.ts`、`apps/manager/src/`、`apps/runtime/src/`。実行先固有の処理は [Manager](manager.md) と [Runtime](runtime.md) の境界で判断 |
| `D/agents/cost.ts`、`packages/core/src/cost.ts` | `apps/runtime/src/usage.ts`、`packages/domain/src/pricing.ts` と `packages/config/src/pricing/`。使用量と単価を分け、[単価の上書き](pricing.md)を先に検討 |
| `D/github.ts`、`D/gh.ts`、`D/pr-watcher.ts`、`D/review-record.ts` | `packages/application/src/pulls/` は開発 PR、`reviews/` はレビュー依頼。`packages/integrations/src/github/`、`apps/runtime/src/github/` が外部操作。対象ホスト、リポジトリ、PR、コミット、再送を確認 |
| `D/intake.ts`、`D/tickets.ts`、`D/schedules.ts` | `packages/application/src/automation/` と `packages/integrations/src/jira/`。[自動受付](automation.md)の重複防止、時刻、停止後の挙動を確認 |
| `D/audits.ts`、`D/memory.ts`、`D/risk-assessment.ts` | `packages/application/src/audit/`、`packages/domain/src/audit/`、`packages/application/src/records/`。[監査](audit.md)と[学習](learning.md)で何を記録し、次の依頼で何を再利用するかを確認 |
| `D/gateway.ts`、`D/platforms.ts`、`D/secrets.ts` | エージェントによる検索・更新は `packages/application/src/operations/links.ts`、`packages/execution/src/services.ts`、`apps/runtime/src/api/`。固定した操作を移す場合は `packages/application/src/operations/`、`packages/integrations/src/operations/`、`api/credential-proxy-v1.yaml`。認証参照は `packages/config/src/secrets.ts` |
| `D/activity.ts`、`D/projects.ts`、`D/schedules.ts` の保存処理 | `packages/contracts/src/store.ts` と `packages/storage/src/{local,server}/`。SQLite、PostgreSQL、MySQL の永続化、排他、再起動時の動作を確認。旧 DB のテーブルを持ち込まない |

旧版のビルド・配布も点検します。`.github/workflows/ci.yml` と `worklog-history.yml`、`scripts/cli-install.mjs`、`apps/desktop/` の変更を、`.github/workflows/check.yml`、`Makefile`、`docker/` と [配布物の選別](../scripts/release/contents.ts) に対応付けます。[README の資料欄](../README.md#資料) にある公開契約の識別子は、製品やフォークの名称に合わせて一括置換しません。

### どこで拡張するか

- 既存の設定で表現できれば、まず設定例と検証で完結させます。画面と CLI の両方に必要なルールは `packages/domain`、外部処理の順序は `packages/application` に置きます。`domain` の依存は `contracts` のみ、`application` はこの 2 つだけです。
- 新しい外部処理が必要なら、`packages/application/src/ports.ts` と `ports/` で利用側の契約を確認し、対応する実装を `packages/bootstrap/src/ports.ts` で接続します。共有する入出力は `packages/contracts`、実通信や保存はアダプターに置きます。アプリから別のアプリを直接 import しません。
- 実行基盤だけが異なる場合は `api/manager-v2.yaml` の契約で差し替えられるかを先に見ます。接続、試行 ID、停止、結果取得、再起動後の照合、後片付けが対象です。親の環境変数がそのまま子へ渡るとは限りません。必要最小限の参照だけを登録します。
- 外部更新には操作の事前記録、応答喪失時の照合、`packages/application/src/outstanding.ts` での未完了表示が必要です。[外部呼び出しの制限](operations.md#外部サービスの呼び出しを制限する)は `packages/system/src/outbound.ts` と `packages/execution/src/operations/limit.ts` を確認します。独自サービスへ無条件に再送しないでください。
- 複数リポジトリをまとめる変更では `packages/application/src/bundles/` と [組み合わせ検証](bundles.md) を確認します。1 件だけ古い差分になったときに、以前の組み合わせを納品できないことも確かめます。

## 4. 設定とデータの移行を分ける

| 対象 | v2 での扱い |
|---|---|
| 登録 | `~/.sacty/config.yaml` の `projects` に名前とプロジェクトコンテキストの Git URL を並べる。試験や併用は `SACTY_CONFIG` の専用ファイルか `SACTY_PROJECTS_JSON` で分け、旧形式の設定を変更しない |
| プロジェクト | 既定ブランチ直下の `sacty.project.yaml` と `repositories.yaml`。対象、ブランチ、変更範囲、作業環境、検証を定義する。Org の全件を暗黙に許可しない |
| 運用設定 | `-config` で渡す `sacty-v2.yaml` で `git_access`、実行先、イメージ、検証、接続先、認証の参照を管理する。通常の登録とは独立している。`services` を使う場合は、実行側と制御側の両方で登録を確認する |
| 履歴と DB | `-state` で試験専用の保存先を選ぶ。サーバー DB は v2 用の空の DB を用意する。v1 のタスク、履歴、DB、進行中の試行は取り込まない |
| 認証とユーザー | 共有環境の [OIDC](oidc.md) では信頼する入口と作成者を確認する。依頼を登録した人、Issue の著者、実行に使うアカウントを混同しない。資格情報の値はソース、台帳、PR に残さない |

1. [定義ファイルの変換](convert-v1.md) で扱えるのは v1.31.0 のプロジェクトエクスポート形式 5 です。独自の項目があるファイルは拒否されます。元の形式と照合し、追加項目ごとに移植先を記録してから、機密情報を含まない変換用の写しで追加項目だけを除きます。原本は変更しません。`convert-v1` は案を表示します。コード改変や承認、DB の移行は行いません。
2. [規約の相違点](git-project.md#v1310-の規約との違い) を読み、親子の規約、`rules.md` と `rules/` の優先、`locked`、`remove`、別 Git やサブモジュール、必要なスキルを実例で照合します。v1 の MCP や Gateway、Compose の互換動作、任意のイメージ構築がそのまま利用できるとは仮定しません。
3. [作業環境](environments.md) と [イメージ](../docker/images/README.md) を対応付けます。用意したイメージを運用側で登録し、リポジトリ側で利用可能な範囲を選びます。調査など対象コードがない場合の環境も試します。独自レジストリについては、取得元、認証参照、実行 CPU と Runtime の互換性を確認します。
4. 最初は試験用の Git と保存先で [運用設定](settings.md) を確認します。ビルド後は `bin/sacty-v2 -config 試験設定 -state 試験保存先 check`、同じ指定で `projects 登録名 -context` を実行し、参照先、規約の採否、検証、AI の送信先と許可を照合します。設定確認でも Git を取得する場合があります。接続の許可範囲を先に決めます。
5. GitHub への書き込み、外部サービスの更新、チケットの自動受付とスケジュールは個別に確認します。GitHub の作業対象を登録するとドラフト PR が自動作成され得ます。実リポジトリを使う前に [発行を止める設定](settings.md#書き込みを止める) を確認し、同じ対象を複数の受付が処理しないようにします。

### 同じ端末で登録を切り替える場合

`convert-v1` は Git に置く定義の変換、`migrate-v1` はローカルの登録の切り替えに使います。どちらも履歴を移すコマンドではありません。v1 でプロジェクトの保存方法や DB の列を変えたフォークでは、`apps/cli/src/migrate.ts` の読み取りと `packages/config/src/migrate-v1.ts` の判定を先に確認します。

1. ソースの試験は空の一時 HOME に合成データを用意し、v1.31.0 の `projects(id, definition)`、フォーク固有の設定、同名プロジェクト、特定の ref・path の扱いを確認します。v1 の実 DB や認証情報を Codex、テスト、PR に渡しません。
2. プロジェクトコンテキストの準備後、切り替える端末で v1 を停止し、利用者が `bin/sacty migrate-v1` で登録案を確認します。旧名と Git の対応を自動で確定できない場合は `--map 旧ID 登録名 定義のGitURL` を指定します。未解決の登録を黙って落としません。
3. [バックアップと置き換え](migrate-v1.md#3-バックアップと置き換え)に従って同じ引数に `--apply` を追加します。バックアップと設定のパーミッション、再実行で変更がないこと、v1 の DB が維持されていることを確認します。原本を切り替えるのは移植用 PR とは別の運用作業です。

### 外部サービスの移植例

v1 で Gateway や MCP に追加した機能は、**誰が呼び出すか**で移植先を選びます。v1 のトークンや任意の接続先を一括で引き継ぎません。

| 既存の使い方 | v2.0.1 で確認する経路 | 受け入れ試験 |
|---|---|---|
| エージェントの検索、指定ページの配下に作成、複数ページの編集 | [運用設定の `services`](linked-services.md) → `apps/web/src/features/create/linked-services.tsx` → `packages/application/src/operations/links.ts` → `packages/execution/src/services.ts` → `apps/runtime/src/api/` | URL なしでも全接続が見える。GET だけの接続と更新できる接続を同じ依頼で確認。変更後は再取得し、通信断で再送しない |
| 認証を付加する仕組み | 標準サイドカーは `standard`、用意済みのループバック Proxy は `external`、直接接続は `disabled`。[Manager の仕様](manager.md)と[Runtime の受け渡し](runtime.md#外部サービスの呼び出し)を確認 | 3 経路でモデルに見える名前と URL が同じ。接続失敗で直接通信に切り替わらない。認証値が引数、タスク履歴、回答に出ない |
| チケットからの起票、定期受付、結果通知 | [自動受付](automation.md)の `jira`。エージェントの接続とは別に許可する | 同じチケットの重複防止。取り込み専用の認証がエージェント側に出ない |
| 登録された操作、専用ページの発行 | [外部作業](operations.md)、[ページ公開](pages.md) | それぞれの承認・照合を維持。通常の依頼に対する更新許可を流用しない |

各機能の試験では v1 で依存していたパスやツール名だけでなく、対象が見つからない場合、読み取りだけ許可した場合、部分的に更新済みの場合を台帳に記録します。UI を改変したフォークは、依頼の共通フォーム、日英切り替え、複数リポジトリへの切り替え時の書きかけ保持も比較してください。

## 5. 機能単位で移植して検証する

### U のままで動かしてから変更する

```sh
git worktree add -b "feat/issue-$ISSUE-port" "$LAB/port" "$U"
(
  cd "$LAB/port"
  npm ci --ignore-scripts --no-audit --no-fund
  node --import tsx --test apps/cli/tests/program.test.ts
)
```

上流だけの状態で関係する試験を先に実行し、失敗があれば環境の問題と移植の問題を分けます。例は CLI の試験です。実際には台帳の 1 行ごとに次の順で進めます。

1. F で守る動作と変えてはいけない動作を、差分、既存テスト、呼び出し側から確認します。F を実行する場合は隔離した試験環境を使います。実運用の認証情報や既存の DB は使いません。
2. U に同じテストを当てます。既に通る場合は仕様差を再確認し、本体を変更せずに済むか判断します。足りない場合は意図した理由で失敗することを確かめます。依存不足や旧パスの解決失敗は機能差の証拠になりません。
3. 利用者の操作から結果までを一つの変更単位にして移植します。既存の命名、層の依存、エラーと再試行の扱いに合わせます。旧 daemon や旧プロジェクト DB を丸ごと復元しません。
4. 対象の試験と周辺の既存テストを実行し、台帳に結果を書きます。機能ごとに `$LAB/port` の作業ブランチへコミットします。コミット前に対象パスを指定してステージし、`git diff --cached --check` と差分を確認します。生成物、調査台帳、資格情報は含めません。

### 例　CLI の独自出力を移す

前述の CLI-1 は説明用のフォーク機能です。上流の標準機能と区別してください。

- F では `packages/cli/src/index.ts` の引数処理で、版の表示時だけ `--json` を見ていたとします。利用側は `{"version":"…"}` の 1 行を期待します。
- U では `apps/cli/src/program.ts` の `readGlobals` が両方の引数を読み、`runProgram` は設定を開く前に版を返します。`apps/cli/tests/program.test.ts` の既存の版表示のテストを基に、同時指定の出力と通常表示の維持を確かめます。
- 変更は CLI に閉じます。版は `apps/cli/src/usage.ts` の `productVersion` を使い、番号を直書きしません。ヘルプと利用者向けの説明を揃えます。別の引数順、設定なし、通常の JSON 出力、通常の `--version`、パッケージ化した CLI も確認します。

### 変更に合わせて試験を選ぶ

| 変更した責務 | 最初の確認 | 境界をまたぐ確認 |
|---|---|---|
| 受付、判断、修正、承認 | `packages/domain/tests/`、`packages/application/tests/` で許可・拒否、古い版、重複操作を確認 | 人の指摘から修正、再検証、再承認を通し、指摘と無関係な挙動も維持 |
| プロジェクト定義、規約、許可 | `packages/config/tests/sacty-v1/`、`packages/config/tests/permit.test.ts`、`packages/integrations/tests/contextlayers/` | 受付後の許可取消、利用不可の親、対象外のリポジトリを確認 |
| 画面、HTTP、CLI | `apps/control/tests/`、`apps/cli/tests/` と `apps/web/` の既存試験 | 手元と遠隔の CLI、画面の日英、作成者、競合した操作を確認 |
| 実行基盤、認証、外部操作 | `apps/manager/tests/`、`apps/runtime/tests/`、`packages/execution/tests/` の該当部分 | `make manager-test`、`make handover-test`、`make proxy-docker-test` から選ぶ。応答喪失後に更新を二重送信しない |
| 保存と排他 | `packages/storage/tests/` で古い版の書き込みと再開を確認 | `make storage-test`、`make socket-test`。対象の DB と接続形態で試す |
| 配布物 | [配布に含めるファイルの判定](../scripts/release/contents.ts)と必要なライセンスを確認 | コミットした版で `make dist dist-check`。展開したものから独自機能を実行 |

判断の分岐は小さいテストで確かめ、外部依存は必要な応答だけを返す簡単なモックで代替します。統合試験は正常経路と、再送や排他など境界でしか確かめられない失敗に絞ります。手元で模擬した項目と実機で確認した項目は分けて記録します。

```sh
(
  cd "$LAB/port"
  git diff --check "$U" HEAD
  require_clean .
  make check web-check
  make local-test
)
```

画面の検査とローカルの統合試験には追加のツールや Docker が要ります。実行前に `Makefile` と `.github/workflows/check.yml` の前提とイメージ名を確認し、試験専用の環境を使います。未実行の検査を合格扱いにしません。

## 6. フォークへ渡す差分を確定する

### 先に U → P をレビューする

```sh
P=$(git -C "$LAB/port" rev-parse HEAD)
require_clean "$LAB/port"
git merge-base --is-ancestor "$U" "$P"
git diff --check "$U" "$P"
git diff --name-status -M "$U" "$P"
git diff --no-renames --name-status "$F" "$P" > "$LAB/rollout.txt"
printf 'P=%s\n' "$P" >> "$LAB/revisions"
```

指摘を直したらコミット後にこの節の検査を繰り返し、新しい P を記録します。結合には最後に記録した P を使います。レビューでは、まず小さい U → P で独自機能を確認し、次に F → P の削除と置き換えを台帳に照合します。特に F だけにある運用スクリプト、CI、ビルド資材、アクセス制限、翻訳、通知、ライセンスを見落とさないでください。台帳の未分類と要確認が 0 件で、廃止の合意、試験結果、残る制約が揃ってから先へ進みます。

### 両方の履歴を残す場合

以下は、フォークの統合先をレビュー済みの P の内容に置き換えることに合意した場合の手順です。**この結合では F のファイルを一切自動採用しません。** 移植し忘れた機能は、そのまま消えます。判断待ちがあれば結合せず、P と台帳までを渡してください。

F を変更せず、別のブランチを P から作ります。作業場所を間違えないよう、最初にフォークのルートへ戻り、次を実行します。`-s ours` は現在側のツリー全体を採用する戦略です。衝突した行だけを優先する `-X ours` とは結果が違います。F 側から行うと旧コードが残ります。

```sh
P=$(sed -n 's/^P=//p' "$LAB/revisions" | tail -n 1)
test "$P" = "$(git -C "$LAB/port" rev-parse HEAD)"
require_clean "$LAB/port"
git merge-base --is-ancestor "$U" "$P"
git fetch --no-tags origin "refs/heads/$TARGET"
test "$(git rev-parse 'FETCH_HEAD^{commit}')" = "$F"
DELIVERY="feat/issue-$ISSUE-deliver"
git worktree add -b "$DELIVERY" "$LAB/delivery" "$P"
test "$(git -C "$LAB/delivery" rev-parse HEAD)" = "$P"
require_clean "$LAB/delivery"
if ! git merge-base --is-ancestor "$F" "$P"; then
  git merge-base "$P" "$F" > /dev/null
  git -C "$LAB/delivery" merge --no-ff -s ours "$F" \
    -m "merge: 検証した移植版を保ち、移行元の履歴を結合する"
fi
H=$(git -C "$LAB/delivery" rev-parse HEAD)
git merge-base --is-ancestor "$F" "$H"
git merge-base --is-ancestor "$P" "$H"
git diff --quiet --no-ext-diff --no-textconv "$P" "$H"
test "$(git rev-parse "$P^{tree}")" = "$(git rev-parse "$H^{tree}")"
require_clean "$LAB/delivery"
printf 'H=%s\n' "$H" >> "$LAB/revisions"
git diff --no-renames --shortstat "$F" "$H"
```

- F が進んでいたら旧 F → 新 F の変更を追加で棚卸しし、P の実装と試験を更新します。履歴が分岐した場合も自動的に上書きしません。結合後に F が進んだ場合は、古い H のままマージせず、新しい先端に対して確認し直します。
- リポジトリの規則でマージコミットを禁止している場合は、この結合を使いません。移植版を独立した基準ブランチにするか、履歴を別途記録して通常の変更として受け渡すかを管理者と決めます。
- 送信が許可された場合だけ、`DELIVERY` を対象フォークの新しいブランチへ通常 push し、同じフォークの `TARGET` 宛てに PR を作ります。上流へ送らないでください。GitHub のフォークでは PR の宛先が上流になっていないか URL と owner を確認します。
- PR には B・F・U・P・H、U → P の独自変更、廃止の合意、設定・認証・DB の変更、合格と未検証の範囲を記載します。大きすぎて Web で差分を全表示できない場合にも、レビュー担当がローカルで再現できるようにします。
- 上流の CI は `main` 宛ての PR を検査します。別の統合先を使うフォークではワークフローと [ワークフローのテスト](../scripts/node/tests/workflow.test.ts) の条件を調整し、H に対して検査が実行されたことを確認します。
- H の CI と配布物を検査します。両方の履歴を残す場合は squash や rebase を使わずマージし、最終コミットで F と U と P が祖先にあること、承認したツリーと一致することを再確認します。

## 7. Codex に渡す指示の例

下の角括弧を埋め、権限と対象を明示します。フォーク側の実装が非公開なら、差分や台帳を上流の Issue や外部サービスへ送らないでください。

```text
上流 sert-xx/sacty の v2.0.1 にある docs/fork-migration-v2.md を読み、
[対象フォーク] の [対象ブランチ] を v1.31.0 から移行してください。
作業番号は [番号]、接続・変更を許可する範囲は [範囲] です。
優先して守る動作は [利用中の機能、外部から呼ばれる仕様、禁止事項] です。

最初に B、F、U と祖先関係を確認し、B → F の全パスを機能に対応付けてください。
差分にある仕様と推測した要件、機能要件と非機能要件を分けます。
各機能の根拠、U での相当機能、移植先、受け入れ条件と試験を台帳に記録し、
未分類数、廃止候補、判断が必要な点、独立に進められる順序を報告してください。

判断が不要な機能から U ベースの別作業ツリーで移植し、機能単位で検証・コミットしてください。
元の作業や設定、DB に触れず、秘密情報は開かず、実サービスへの更新は行いません。
機能ごとに試験結果と残件を台帳に追記し、再開できるようにしてください。
U → P と F → P を別々にレビューし、旧側だけの削除と差分の取りこぼしを点検してください。
未解決の判断、失敗、未実施の試験は明示してください。
履歴結合、push、PR 作成、マージ、リリースは明示された許可の範囲でのみ行ってください。
```
