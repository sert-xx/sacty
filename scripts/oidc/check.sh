#!/bin/sh
# Start the real proxy image with the files in examples/oidc and check what it
# lets through. There is no identity provider, so nobody can log in here. The
# containers share only a loopback, and nothing is pulled or published.
set -eu
umask 077
cd "$(dirname "$0")/../.."
official=$(sed -n 's/^ *image: [$]{SACTY_OIDC_PROXY_IMAGE:-\(.*\)}$/\1/p' examples/oidc/compose.yaml)
proxy=${SACTY_OIDC_PROXY_IMAGE:-$official}
probe=${SACTY_OIDC_PROBE_IMAGE:-$(sed -n 's/^ARG BASE_IMAGE=//p' docker/Dockerfile)}
for image in "$proxy" "$probe"; do
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    echo "$image がありません。先に docker pull で取得してください。" >&2
    exit 1
  fi
done

origin=https://sacty.example.org
issuer=https://issuer.invalid
client=sacty-check
lab=$(mktemp -d "${TMPDIR:-/tmp}/sacty-oidc.XXXXXXXX")
name=$(basename "$lab")
cleanup() {
  docker rm -f "$name-proxy" "$name-probe" >/dev/null 2>&1 || :
  rm -rf "${lab:?}"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

compose() {
  SACTY_IMAGE=sacty.invalid/check SACTY_SETTINGS_FILE=/dev/null SACTY_OIDC_SECRETS="$lab" \
    SACTY_V2_PUBLIC_ORIGIN=$origin SACTY_OIDC_ISSUER=$issuer SACTY_OIDC_CLIENT_ID=$client \
    docker compose --env-file /dev/null -f examples/oidc/compose.yaml "$@"
}
# The example must start the same image that is checked here.
if ! compose config --images | grep -Fxq "$proxy"; then
  echo "compose.yaml が $proxy を使いません。" >&2
  exit 1
fi
# Compose has to accept the layer for the Manager on top of it. Nothing is started.
if ! (
  export SACTY_DB_DSN=check SACTY_AI=check SACTY_GITHUB_READ=check SACTY_TEAM_PROJECTS='{}'
  export SACTY_MANAGER_DIR="$lab"
  compose -f examples/oidc/manager.compose.yaml config --quiet
); then
  echo 'manager.compose.yaml を compose.yaml に重ねられません。' >&2
  exit 1
fi

mkdir -p "$lab/etc" "$lab/run/proof" "$lab/run/client" "$lab/run/cookie"
openssl rand -hex 32 | tr -d '\n' > "$lab/run/proof/token"
openssl rand -hex 32 | tr -d '\n' > "$lab/run/client/secret"
openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n' > "$lab/run/cookie/secret"
cp examples/oidc/oauth2-proxy.cfg "$lab/etc/oauth2-proxy.cfg"
# Only discovery is replaced, with addresses that never resolve.
awk -v "issuer=$issuer" '
  { print }
  /^    provider: oidc$/ {
    print "    loginURL: " issuer "/auth"
    print "    redeemURL: " issuer "/token"
  }
  /^      issuerURL: / {
    print "      skipDiscovery: true"
    print "      jwksURL: " issuer "/keys"
  }
' examples/oidc/alpha.yaml > "$lab/etc/alpha.yaml"

docker image inspect --format '{{.Id}}' "$proxy"
docker run --rm --pull=never --network none "$proxy" --version

user=$(id -u):$(id -g)
docker run -d --name "$name-probe" --pull=never --network none --user "$user" \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -e "SACTY_V2_PUBLIC_ORIGIN=$origin" -e "SACTY_OIDC_ISSUER=$issuer" -e "SACTY_OIDC_CLIENT_ID=$client" \
  -e SACTY_PROXY_TOKEN_FILE=/run/oidc/proof/token \
  --mount "type=bind,src=$PWD/scripts/oidc,dst=/check,readonly" \
  --mount "type=bind,src=$lab/run/proof,dst=/run/oidc/proof,readonly" \
  --entrypoint sleep "$probe" 120 >/dev/null
# The extra route skips the login. It shows which headers reach Sacty when the
# proxy knows no person.
docker run -d --name "$name-proxy" --pull=never --network "container:$name-probe" --user "$user" \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -e "SACTY_OIDC_ISSUER=$issuer" -e "SACTY_OIDC_CLIENT_ID=$client" \
  -e "OAUTH2_PROXY_REDIRECT_URL=$origin/oauth2/callback" \
  --mount "type=bind,src=$lab/etc,dst=/etc/oidc,readonly" \
  --mount "type=bind,src=$lab/run,dst=/run/oidc,readonly" \
  "$proxy" --config=/etc/oidc/oauth2-proxy.cfg --alpha-config=/etc/oidc/alpha.yaml \
  '--skip-auth-route=^/oidc-check$' >/dev/null

if ! docker exec "$name-probe" node /check/probe.ts; then
  docker logs --tail 20 "$name-proxy" >&2
  exit 1
fi
