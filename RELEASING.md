# 公開の手順（保守者用）

Sacty v2 の候補と正式版を、v1 の利用者に影響を与えずに公開する手順です。**公開は人が決めて、人が実行します。** CI は読み取りの権限だけで検査し、タグ、リリース、配布物を残しません。

## 守ること

| 対象 | 決まり | 理由 |
|---|---|---|
| `main` | v1 のまま残す。v2 をマージせず、改名もしない | v1 の更新手順は `git pull origin main`。v2 が入ると、確認なしで v1 が置き換わる。CI は v2 から `main` への PR を失敗させるが、マージは禁止しない |
| `v2` | v2 の変更はここだけに入れる | v1 の修正版と混ぜない |
| 既定のブランチ | `main` のままにする。変更は[正式版](#正式版を公開するとき)で初めて検討する | v1 の導入手順は、ブランチを指定せずに clone する |
| Latest | v1 の最新版だけに付ける。v2 は候補も正式版も `--latest=false` を明示する | v1 は Latest の版を見て更新を知らせる。[GitHub](https://docs.github.com/en/rest/releases/releases) は下書きとプレリリースを Latest にしないが、正式版は省略すると Latest にする |
| 公開したタグと配布物 | 動かさず、差し替えない。直すときは版を上げる | 受け取った人が、版、元のコミット、SHA-256 を照合する |

## 1. 候補を決めて検査する

1. 製品の版はルートの `package.json` だけで決める。作業ブランチのルートで `npm version --no-git-tag-version --ignore-scripts 新しい版` を実行し、`package.json` と自動更新された `package-lock.json` を一緒にコミットする。CLI、配布ファイル名、同梱の記録はこの版を使う。各ワークスペース、API、依存ソフトウェアの版は独立している。
2. README の公開状態の説明を、公開した後に読んでも正しい文にする。配布物に入るため、後から直せない。
3. `v2` への PR をマージし、`checks` の成功を確かめる。
4. 同じコミットで、配布物からの再開とソースの再ビルド、実行環境別の試験（`extended`）も動かす。手動起動が使えない場合は、検査用の `v2-candidate` を作成するか、同じ履歴の先に進める。すでに同じ版なら既存の実行を確認する。履歴が分かれていたら、上書きせず管理者に確認する。

```sh
git fetch origin
COMMIT=$(git rev-parse origin/v2)
git push origin "$COMMIT:refs/heads/v2-candidate"
```

通常の PR は `make ci` までです。候補は `checks` と `extended` の全ジョブが成功したことを確認します。ソース配布物は深いディレクトリに展開して作り直し、Unix ソケットを使う Manager の接続も試します。

失敗と、飛ばされた試験の名前を記録します。CI は Linux だけで動き、実際の AI、GitHub への投稿、クラウドは試しません。別に確かめた範囲と、確かめていない範囲を分けておきます。

## 2. 配布物を作る

検査に合格したコミットだけを取り出し、同じシェルで続けます。手元の Docker で画面の実操作と完了後の学習を試します。レビュー後の修正と再承認は `dist-demo-test` で配布物から確認します。

```sh
git worktree add --detach ../sacty-v2-release "$COMMIT"
cd ../sacty-v2-release
make ui-test learning-test
make dist dist-check
make dist-demo-test   # Docker と jq が必要
echo "$COMMIT"
```

`make dist-check` が示す版とコミットが、候補と同じことを確かめます。作り直すと SHA-256 が変わることがあります。**この後は作り直さず、見直したものをそのまま公開します。**

## 3. 人が見直す

`make dist-check` が見つけるのは、欠け、記録との違い、版の違い、決まった場所にある非公開のファイルです。次は人が判断します。

| 見るもの | 判断すること |
|---|---|
| 2 つの配布物の `RELEASE.json` | 非公開の資料、個人の情報、使わない機能のファイルがない |
| 展開した README と START.md | 書いてあるとおりに始められる。公開状態と、確かめていない範囲が実際と同じ |
| [v1 と並べて試す手順](docs/coexist-v1.md) | v1 の設定と DB を使わせず、戻す手順がある |
| `THIRD_PARTY_NOTICES.txt` と依存の変更 | 追加された部品と利用条件を受け入れられる |
| `.github/` と `scripts/release/` の変更 | CI に、書き込み権限、秘密、自動公開が加わっていない |
| 検査の結果 | 同じコミットで CI と手元の画面・学習試験に合格した。実行した OS と、試験内で省かれた項目・理由を記録した |
| リリースの説明文（`../NOTES.md` に用意する） | 候補か正式版か、v1 はそのまま使えること、確かめていない範囲を書いた |

一つでも判断できなければ公開しません。

## 4. 公開する

ここから GitHub に書き込みます。公開を決めた人が、自分の `gh` の認証で実行します。`REPO` は公開先に直します。版は検査したコミットから読みます。下の確認で版が空、ファイルが足りない、または検査時と異なる場合は公開を止めます。

```sh
REPO=所有者/リポジトリ
VERSION=$(git show "$COMMIT:package.json" | jq -er .version)
test -n "$VERSION" && ls "dist/sacty-v2-$VERSION.tar.gz" "dist/sacty-v2-$VERSION-source.tar.gz" dist/SHA256SUMS
LATEST=$(gh api "repos/$REPO/releases/latest" --jq .tag_name)
MAIN=$(git ls-remote origin refs/heads/main)
echo "$LATEST / $MAIN"   # LATEST が v1 の版でなければ、ここで止める
```

まずタグを送り、下書きを作ります。下書きは、書き込み権限のある人だけに見えます。

```sh
git tag -a "v$VERSION" "$COMMIT" -m "Sacty v2 $VERSION"
git push origin "refs/tags/v$VERSION"
gh release create "v$VERSION" --repo "$REPO" --verify-tag --draft --prerelease --latest=false \
  --title "Sacty v2 $VERSION" --notes-file ../NOTES.md \
  "dist/sacty-v2-$VERSION.tar.gz" "dist/sacty-v2-$VERSION-source.tar.gz" dist/SHA256SUMS
```

送ったファイルを受け取り直し、見直したものと同じことを確かめます。

```sh
RECEIVED=$(mktemp -d)
gh release download "v$VERSION" --repo "$REPO" --dir "$RECEIVED"
cmp dist/SHA256SUMS "$RECEIVED/SHA256SUMS"
node_modules/.bin/tsx scripts/release/check.ts "$RECEIVED"
```

画面で説明文とファイルを見て、公開します。

```sh
gh release edit "v$VERSION" --repo "$REPO" --draft=false --prerelease --latest=false
```

最後に、v1 への影響がないことを確かめます。「同じ」の行が 1 つでも出なければ、すぐに[直します](#間違えたとき)。

```sh
test "$(gh api "repos/$REPO/releases/latest" --jq .tag_name)" = "$LATEST" && echo 'Latest は同じ'
test "$(git ls-remote origin refs/heads/main)" = "$MAIN" && echo 'main は同じ'
```

## 正式版を公開するとき

手順は候補と同じです。`--prerelease` だけを外し、**`--latest=false` は残します。** 次の 2 つは、このとき初めて検討します。どちらもリポジトリの管理者が決めます。

- **既定のブランチ**　`v2` に変えると、ブランチを指定しない clone は v2 になります。先に v1 の導入手順を `git clone -b main` に直し、古い手順を使う人への影響を受け入れられる場合だけ変えます。`main` のままでも公開できます。
- **ブランチの保護**　`main` と `v2` で、強制 push と削除を禁止し、PR を必須にします。v2 の `checks` を必須にするのは `v2` だけです。v1 の PR では動かないため、`main` で必須にすると v1 の修正版をマージできません。

## v1 の修正版を公開するとき

`main` だけで直し、v1 の版のタグで公開します。`gh release create` には `--latest` を明示します。v2 の公開は v1 の画面には出ないため、知らせる場合は v1 の修正版の説明文に書きます。

## 候補を取り下げるとき

`REPO` と `VERSION` には取り下げるリポジトリと版（先頭の `v` を除く）を明示します。現在の作業ブランチから推測しません。

`gh release view "v$VERSION" --repo "$REPO" --json tagName,isDraft,url` で対象と公開状態を確認します。リポジトリ、版、タグのコミットが想定と違えば操作を止めます。

- **下書き**　公開を中止します。ほかの保守者が公開しないよう知らせ、画面で対象を再確認して下書きだけを削除します。タグは残します。
- **公開済み**　説明文の冒頭に取り下げた日、影響と回避策、代わりに使う版を書きます。すでに取得した配布物は回収できません。移行を始めた人には [v1 への切り戻し](docs/coexist-v1.md) を案内します。認証情報が含まれていた場合は先に失効させます。

`main`、Latest、タグが変わっていないことを再確認します。修正は新しい版で検査し、元のタグや配布物は再利用しません。

## 間違えたとき

| 起きたこと | 直し方 |
|---|---|
| v2 が Latest になった | `gh release edit v1の最新のタグ --repo "$REPO" --latest` で戻す。v1 の画面の知らせは、次の確認で消える |
| v2 を `main` に入れた | 取り消しのコミットを加える。強制 push では戻さない。更新済みの手元に v2 が残り、次の `git pull` が止まる |
| タグを送った後に誤りが見つかった | 下書きなら消す。公開した後なら、使わないよう説明文に書く。どちらも版を上げ、1 からやり直す |
| 秘密を公開した | 先にその認証情報を失効させ、リリースから外す。受け取り済みのものは消せない |
