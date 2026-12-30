#!/bin/sh
# Check that the examples agree with each other and with Sacty, and that
# render.sh replaces only the proxy image. Needs no daemon and no network.
set -eu
export LC_ALL=C
cd "$(dirname "$0")/../.."
unset SACTY_OIDC_PROXY_IMAGE
lab=$(mktemp -d "${TMPDIR:-/tmp}/sacty-oidc-test.XXXXXXXX")
trap 'rm -rf "${lab:?}"' EXIT
fail() {
  echo "oidc: $1" >&2
  exit 1
}
alpha=examples/oidc/alpha.yaml
compose=examples/oidc/compose.yaml
kubernetes=examples/oidc/kubernetes.yaml
manifests="$kubernetes examples/oidc/cloud-run.yaml"

# Every place names the same pinned image.
for file in $compose $manifests docs/oidc.md; do
  grep -q 'quay\.io/oauth2-proxy/oauth2-proxy:' "$file" || fail "no image: $file"
done
official=$(grep -hoE 'quay\.io/oauth2-proxy/oauth2-proxy:[A-Za-z0-9._@:-]+' \
  $compose $manifests docs/oidc.md | sort -u)
test "$(printf '%s\n' "$official" | wc -l)" -eq 1 || fail 'different images'
printf '%s\n' "$official" | grep -Eq ':v[0-9.]+@sha256:[0-9a-f]{64}$' || fail 'not pinned'

# The formatter decides which quotes the source uses.
trusted_headers() {
  grep -rhoE "[\"']x-sacty-[a-z-]+[\"']" "$1" | tr -d "\"'" | sort -u
}
printf '%s\n' "'x-sacty-one'" '"x-sacty-two"' > "$lab/quotes.ts"
test "$(trusted_headers "$lab/quotes.ts" | wc -l)" -eq 2 || fail 'the quotes hide a trusted header'

# A header that Sacty trusts but the proxy keeps could be written by anyone.
trusted=$(trusted_headers apps/control/src)
injected=$(sed -n 's/^  - name: \(X-Sacty-.*\)$/\1/p' "$alpha" | tr 'A-Z' 'a-z' | sort)
test -n "$trusted" || fail 'found no trusted headers in Sacty'
test "$trusted" = "$injected" || fail 'trusted and injected headers differ'
test "$(grep -c '^  - name: ' "$alpha")" -eq "$(grep -c '^    preserveRequestValue: false$' "$alpha")" ||
  fail 'a header keeps the value of the caller'

# The same proxy works everywhere only if it is started with the same options and
# finds its two files and three secrets under the same paths.
options() {
  grep -oE -- '--[a-z-]+=/[A-Za-z0-9./-]+' "$1" | sort
}
expected=$(options "$compose")
for file in $manifests; do
  test "$(options "$file")" = "$expected" || fail "the proxy is started differently: $file"
done
paths=$({
  printf '%s\n' "$expected" | sed 's/^[^=]*=//; s|/[^/]*$||'
  grep -hoE '/run/oidc/[a-z]+' "$alpha" examples/oidc/oauth2-proxy.cfg
} | sort -u)
test "$(printf '%s\n' "$paths" | wc -l)" -eq 5 || fail "files of the proxy: $paths"
for path in $paths; do
  for file in $compose $manifests; do
    grep -Eq "(mountPath|target): ${path}[/, ]" "$file" || fail "$path is not mounted: $file"
  done
done

# Sacty reads its settings only from a file that is not a link, and the proof
# only if others cannot read it. 288 is 0440 for Cloud Run.
config=$(sed -n 's/^ *args: \[-config, \([^,]*\), serve\]$/\1/p' "$kubernetes")
test -n "$config" || fail 'found no settings file in kubernetes.yaml'
grep -Fq "mountPath: $config, subPath: ${config##*/}," "$kubernetes" || fail "$config is mounted as a link"
for file in $manifests; do
  grep -A 1 '^ *- name: oidc-proof$' "$file" | grep -Eq 'defaultMode: (0440|288),' ||
    fail "others can read the proof: $file"
done

# The login test is only meaningful with the settings of the example.
settings=$(sed -n '/^  sacty:$/,/^  oidc-proxy:$/s/^      \(SACTY_[A-Z0-9_]*\): .*/\1/p' "$compose")
test -n "$settings" || fail 'found no settings of Sacty in compose.yaml'
for setting in $settings; do
  grep -Eq -- "-e \"?$setting=" scripts/oidc/login/test.sh || fail "$setting is not used in the login test"
done

digest=sha256:$(printf '%064d' 7)
for file in $manifests; do
  sh scripts/oidc/render.sh "$file" > "$lab/default"
  cmp -s "$file" "$lab/default" || fail "changed without an override: $file"

  # Another host, port, path, tag or digest replaces the whole name.
  for mirror in \
    mirror.example:5000/team/login:v7-custom \
    "mirror.example:5000/team/login@$digest" \
    "mirror.example/login:v7@$digest" \
    local/login:trial; do
    SACTY_OIDC_PROXY_IMAGE=$mirror sh scripts/oidc/render.sh "$file" > "$lab/custom" || fail "refused: $mirror"
    grep -q "^ *image: $mirror\$" "$lab/custom" || fail "no override with $mirror: $file"
    sed "s|$mirror|$official|" "$lab/custom" | cmp -s "$file" - || fail "changed something else: $file"
  done
done

# Whatever is not exactly one image name must not reach a manifest.
mirror=mirror.example:5000/team/login:v7
cr=$(printf '\r')
for image in \
  mirror.example:5000/team/login \
  "https://$mirror" \
  mirror.example:port/login:v7 \
  mirror.example/login: \
  mirror.example/login@sha256:123 \
  "$mirror@$digest@$digest" \
  "-$mirror" \
  "$mirror # comment" \
  "$mirror|" \
  "$mirror&" \
  "$mirror\\n" \
  "'$mirror'" \
  "\"$mirror\"" \
  "$mirror$cr" \
  "$mirror
" \
  "x
$mirror" \
  "$mirror
          command: [other]"; do
  if SACTY_OIDC_PROXY_IMAGE=$image sh scripts/oidc/render.sh "$kubernetes" > "$lab/out" 2>/dev/null; then
    fail "accepted: $image"
  fi
  test ! -s "$lab/out" || fail "printed a manifest for: $image"
done
echo 'oidc: pinned image, trusted headers, proxy files, settings and image override OK'
