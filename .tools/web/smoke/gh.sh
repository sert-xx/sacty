#!/bin/sh
# Stands in for GitHub. It keeps what would be sent next to itself and never
# connects. Creating a branch or a PR loses its reply, so the caller has to look
# it up. Besides main, only a branch or a draft that was really sent can be found.
set -eu
d=$(dirname "$0")
base=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
tree=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
new=cccccccccccccccccccccccccccccccccccccccc
head=dddddddddddddddddddddddddddddddddddddddd
sent() { grep -qsF "$2" "$d/$1"; }
case "$1-$2" in
api---hostname)
  case "$4" in
  repos/example/study/*) endpoint=${4#repos/example/study/};;
  *) exit 2;;
  esac
  case "$endpoint" in
  git/ref/heads/main) printf '{"ref":"refs/heads/main","object":{"type":"commit","sha":"%s"}}' "$base";;
  git/commits/"$base") printf '{"sha":"%s","tree":{"sha":"%s"},"parents":[]}' "$base" "$tree";;
  git/trees/"$tree"*) printf '{"sha":"%s","truncated":false,"tree":[{"path":"instructions/common.md","mode":"100644","type":"blob","sha":"%s","size":4}]}' "$tree" "$new";;
  git/blobs/"$new") printf '{"sha":"%s","encoding":"base64","content":"dGVzdA=="}' "$new";;
  git/trees) cat >"$d/patch"; printf '{"sha":"%s"}' "$new";;
  git/commits) cat >"$d/commit"; printf '{"sha":"%s"}' "$head";;
  git/refs) cat >"$d/refs"; exit 1;;
  git/matching-refs/heads/main) printf '[{"ref":"refs/heads/main","object":{"type":"commit","sha":"%s"}}]' "$base";;
  git/matching-refs/heads/sacty-v2%2Fcontext-*)
    ref=refs/heads/sacty-v2/context-${endpoint##*-}
    if sent refs "\"ref\":\"$ref\""; then
      printf '[{"ref":"%s","object":{"type":"commit","sha":"%s"}}]' "$ref" "$head"
    else
      printf '[]'
    fi;;
  git/commits/"$head")
    message=$(sed -n 's/.*"message":"\([^"]*\)".*/\1/p' "$d/commit")
    printf '{"sha":"%s","tree":{"sha":"%s"},"parents":[{"sha":"%s"}],"message":"%s"}' "$head" "$new" "$base" "$message";;
  pulls) cat >"$d/pr"; exit 1;;
  'pulls?state=all&head=example%3Asacty-v2%2Fcontext-'*)
    branch=sacty-v2/context-${endpoint##*-}
    if sent pr "\"head\":\"$branch\"" && sent pr '"base":"main"' && sent pr '"draft":true'; then
      printf '[{"number":7,"html_url":"https://github.com/example/study/pull/7","state":"open","merged_at":null,"draft":true,"head":{"ref":"%s","sha":"%s","repo":{"full_name":"example/study"}},"base":{"ref":"main","repo":{"full_name":"example/study"}}}]' "$branch" "$head"
    else
      printf '[]'
    fi;;
  *) exit 3;;
  esac;;
*) exit 4;;
esac
