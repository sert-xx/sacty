#!/bin/sh
# Run the test files that read one of these variables in their own body. They
# select tests that need a container, a cluster or a database. Other tests belong
# to "npm test". Finding none is an error, because nothing would be checked.
set -eu
cd "$(dirname "$0")/.."
if [ "$#" = 0 ]; then
  echo '使い方: sh scripts/selected-tests.sh <環境変数名の拡張正規表現> [ディレクトリ ...]' >&2
  exit 2
fi
names=$1
shift
if [ "$#" = 0 ]; then set -- apps packages; fi
files=$(find "$@" -name node_modules -prune -o -name '*.test.ts' \
  -exec grep -lE "process\\.env(\\.|\\[['\"])($names)([^A-Z_]|\$)" {} + | LC_ALL=C sort)
if [ -z "$files" ]; then
  echo "$names を使う試験が $* にありません。" >&2
  exit 1
fi
echo "$files"
# No name of a source file contains a space.
# shellcheck disable=SC2086
exec node_modules/.bin/tsx --test $files
