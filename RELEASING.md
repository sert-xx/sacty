# Sacty の正式版を公開する

`main` にマージした 1 コミットを検証し、注釈付きタグと GitHub Release をそのコミットに対応させます。正式版を公開するときに Latest を更新します。CI は読み取り専用です。タグの作成や配布は行いません。

## 1. 版を決めて PR を検査する

- 製品の版はルートの `package.json` で決めます。作業ブランチのルートで `npm version --no-git-tag-version --ignore-scripts 新しい版` を実行し、`package.json` と自動更新された `package-lock.json` を一緒にコミットします。CLI、配布ファイル名、同梱の記録はこの版を使います。ワークスペース、API、依存ソフトウェアの版は独立しています。
- 宛先が `main` であること、PR の最新コミットに通常の検査が成功したこと、変更した機能のローカル試験の結果を確認してマージします。PR の先端や仮のマージ結果にはタグを付けません。
- 以降は Git、GitHub CLI、jq、Node.js、npm、Make、Docker が使える環境で実行します。`origin` と GitHub CLI の既定リポジトリの両方を公開先に合わせます。リポジトリとマージコミットを確かめ、以下を同じ bash で進めます。

```sh
set -eu
set -o pipefail
REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
echo "$REPO"
git fetch --no-tags origin refs/heads/main
COMMIT=$(git rev-parse 'FETCH_HEAD^{commit}')
test "$COMMIT" = "$(gh api "repos/$REPO/commits/main" --jq .sha)"
VERSION=$(git show "${COMMIT}:package.json" | jq -er '.version | select(type == "string")')
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
git log -1 --format='%H %s' "$COMMIT"
gh workflow run check.yml --repo "$REPO" --ref main
gh run list --repo "$REPO" --commit "$COMMIT"
```

`main` への push で始まる通常検査と、手動で始めた `checks` と全 `extended` ジョブが、同じコミットで成功したことを確認します。手動起動が利用できない場合に限り、承認された検査用ブランチへの通常 push で拡張検査を始められます。すでに同じコミットなら既存の実行を確認します。履歴が分かれていたら上書きしません。

```sh
# 手動で開始できなかった場合だけ
git push origin "$COMMIT:refs/heads/v2-candidate"
```

## 2. 配布物を作って見直す

作業中のファイルを混ぜないように、専用の作業ツリーを使います。画面操作、レビュー指摘後の修正と再承認、監査と学習をローカルで試し、配布物の検査とデモも行います。

```sh
WORK=$(mktemp -d)
git worktree add --detach "$WORK/source" "$COMMIT"
cd "$WORK/source"
make local-test
make dist dist-check
make dist-demo-test
STATUS=$(git status --porcelain)
test -z "$STATUS"
READY="sacty-v2-$VERSION"
for folder in "$READY" "$READY-source"; do
  tar -xOf "dist/$folder.tar.gz" "$folder/RELEASE.json" |
    jq -e --arg v "$VERSION" --arg c "$COMMIT" '.version == $v and .commit == $c'
done
```

- `RELEASE.json` にある両方の収録一覧、`THIRD_PARTY_NOTICES.txt`、依存とライセンスを確認します。非公開の資料、個人の情報、認証情報、作業用ファイルを混ぜません。
- 配布版の README と START.md の手順を試し、CLI の版、画面、ソースからの再ビルドを確かめます。検査した配布物は作り直さずそのまま使います。
- リリースノートを `$WORK/NOTES.md` に用意します。主な変更、互換性に影響する点、必要な設定、[移行ガイド](docs/fork-migration-v2.md)、検査した環境と未検証の範囲を明記します。模擬 API と実サービスを区別します。リリースノートの資料リンクは `https://github.com/$REPO/blob/v$VERSION/docs/` 以下の、対象タグとファイル名を含む絶対 URL にします。

## 3. タグを作り、下書きで照合する

ここからリポジトリへの書き込みです。対象、版、コミット、検査結果に疑問があれば公開しません。同名のタグやリリースが既にあれば作り直さず、その内容を確認してください。

```sh
test "$(git rev-parse HEAD)" = "$COMMIT"
test "$(gh api "repos/$REPO/commits/main" --jq .sha)" = "$COMMIT"
test -s "$WORK/NOTES.md"
EXISTING=$(git ls-remote --tags origin "refs/tags/v$VERSION")
test -z "$EXISTING"
git tag -a "v$VERSION" "$COMMIT" -m "Sacty $VERSION"
git push origin "refs/tags/v$VERSION"
test "$(git ls-remote origin "refs/tags/v$VERSION^{}" | cut -f1)" = "$COMMIT"
gh release create "v$VERSION" --repo "$REPO" --verify-tag --draft --latest=false \
  --title "Sacty $VERSION" --notes-file "$WORK/NOTES.md" \
  "dist/$READY.tar.gz" "dist/$READY-source.tar.gz" dist/SHA256SUMS
```

GitHub 側の説明とファイル名を確認し、アップロードした 3 点を新しいフォルダーに取り直します。

```sh
check_download() {
  local received
  received=$(mktemp -d "$WORK/download.XXXXXXXX")
  gh release download "v$VERSION" --repo "$REPO" --dir "$received"
  for asset in SHA256SUMS "$READY.tar.gz" "$READY-source.tar.gz"; do
    cmp "dist/$asset" "$received/$asset"
  done
  node_modules/.bin/tsx scripts/release/check.ts "$received"
}
gh release view "v$VERSION" --repo "$REPO" --json tagName,isDraft,isPrerelease,assets,url
check_download
```

## 4. 正式版を公開して Latest を確認する

対象の下書きであることを確かめて公開します。公開後も同じ版を取得し直し、タグの参照先と Latest を検査します。

```sh
test "$(gh release view "v$VERSION" --repo "$REPO" --json isDraft --jq .isDraft)" = true
gh release edit "v$VERSION" --repo "$REPO" --draft=false --prerelease=false --latest=true
gh api "repos/$REPO/releases/latest" |
  jq -e --arg tag "v$VERSION" '.tag_name == $tag and (.draft == false) and (.prerelease == false)'
test "$(git ls-remote origin "refs/tags/v$VERSION^{}" | cut -f1)" = "$COMMIT"
check_download
```

## 公開を中断するとき

`gh release view "v$VERSION" --repo "$REPO" --json tagName,isDraft,url` で状態を確認してください。通信エラーの後も、書き込みを再実行する前に結果を照合します。

- 下書きなら公開を止め、手元との不一致を調べます。同じ版のタグを別のコミットへ動かしません。
- 公開済みのタグや配布物は差し替えません。影響と回避策を告知し、修正は別の版で検査して公開します。認証情報が混入していれば、先に失効させます。
