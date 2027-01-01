#!/bin/sh
# Print an example manifest with the image named by SACTY_OIDC_PROXY_IMAGE, so
# that a mirror needs no edited copy. Nothing is applied.
set -eu
export LC_ALL=C
if [ "$#" != 1 ]; then
  echo '使い方: sh scripts/oidc/render.sh examples/oidc/kubernetes.yaml|examples/oidc/cloud-run.yaml' >&2
  exit 2
fi
official='quay\.io/oauth2-proxy/oauth2-proxy[:@]'
if ! grep -q "^ *image: $official" "$1"; then
  echo "$1 に、置き換える公式イメージの指定がありません。" >&2
  exit 1
fi
image=${SACTY_OIDC_PROXY_IMAGE:-}
if [ -z "$image" ]; then
  cat "$1"
  exit
fi

# The allowed characters have no special meaning in the sed command, and a name of
# this form is always one plain value in YAML. grep checks each line on its own,
# so the first check is the one that refuses line breaks.
host='[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?'
part='[a-z0-9]+([._-]+[a-z0-9]+)*'
tag=':[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}'
digest='@sha256:[0-9a-f]{64}'
valid=1
case "$image" in *[!A-Za-z0-9._:/@-]*) valid="" ;; esac
printf '%s\n' "$image" | grep -Eq "^($host/)?$part(/$part)*($tag|$digest|$tag$digest)\$" || valid=""
if [ -z "$valid" ]; then
  echo 'SACTY_OIDC_PROXY_IMAGE には、タグか @sha256: のダイジェストまで含むイメージ全体を 1 行で指定してください。' >&2
  exit 2
fi
sed "s|^\( *image: \)$official.*\$|\1$image|" "$1"
