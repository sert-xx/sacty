#!/bin/sh
# Log in through the real proxy image with the files in examples/oidc and a real
# provider (Dex with its built-in test connector). The containers share only a
# loopback, and nothing is pulled or published. Every secret is made for this
# run and removed with it.
#
#   sh scripts/oidc/login/test.sh           only the gate of Sacty, needs npm ci
#   sh scripts/oidc/login/test.sh control   the control process, where both people
#                                           register tasks and act on them before and
#                                           after it is replaced, needs make build
set -eu
umask 077
cd "$(dirname "$0")/../../.."
mode=${1:-gate}
# The first container owns the loopback, so it has to outlive the others.
case "$mode" in
  gate) owner=sacty database="" ;;
  control) owner=db database=postgres:17 ;;
  *) echo '使い方: sh scripts/oidc/login/test.sh [gate|control]' >&2; exit 2 ;;
esac
# A remote Docker cannot see the files of this run.
case "$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || :)" in
  unix:///*) ;;
  *) echo 'この試験は手元の Docker だけを使います。Docker の起動と接続先を確認してください。' >&2; exit 1 ;;
esac
if [ "$mode" = control ]; then
  for file in bin/sacty-control apps/web/out/index.html; do
    if [ ! -f "$file" ]; then
      echo "$file がありません。先に make build を実行してください。" >&2
      exit 1
    fi
  done
fi

official=$(sed -n 's/^ *image: [$]{SACTY_OIDC_PROXY_IMAGE:-\(.*\)}$/\1/p' examples/oidc/compose.yaml)
proxy=${SACTY_OIDC_PROXY_IMAGE:-$official}
node=${SACTY_OIDC_PROBE_IMAGE:-$(sed -n 's/^ARG BASE_IMAGE=//p' docker/Dockerfile)}
dex=ghcr.io/dexidp/dex:v2.46.1@sha256:65b72ca0f4b0bf6d4ada84ec21da8851782563404ac7b8f926923d27ceced9ab
for image in "$proxy" "$node" "$dex" $database; do
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    echo "$image がありません。先に docker pull で取得してください。" >&2
    exit 1
  fi
done

origin=https://sacty.example.org
issuer=https://issuer.example.test
client=sacty-login
# Dex serves plain HTTP on the shared loopback, but names itself by the issuer.
internal=http://127.0.0.1:5556
lab=$(mktemp -d "${TMPDIR:-/tmp}/sacty-login.XXXXXXXX")
name=$(basename "$lab")
cleanup() {
  docker rm -f -v "$name-probe" "$name-proxy" "$name-dex" "$name-sacty" "$name-db" >/dev/null 2>&1 || :
  rm -rf "${lab:?}"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

fail() {
  echo "$1" >&2
  for role in db sacty dex proxy; do
    if docker container inspect "$name-$role" >/dev/null 2>&1; then
      echo "--- $role" >&2
      # Hide whatever is as long as a secret, a token or an authorization code.
      docker logs --tail 20 "$name-$role" 2>&1 | sed -E 's/[A-Za-z0-9_-]{24,}/***/g' >&2
    fi
  done
  exit 1
}

mkdir -p "$lab/app/bin" "$lab/app/apps/web" "$lab/check" "$lab/dex" "$lab/etc" "$lab/state" \
  "$lab/run/proof" "$lab/run/client" "$lab/run/cookie"
openssl rand -hex 32 | tr -d '\n' > "$lab/run/proof/token"
openssl rand -hex 32 | tr -d '\n' > "$lab/run/client/secret"
openssl rand -hex 32 | tr -d '\n' > "$lab/check/secret"
openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n' > "$lab/run/cookie/secret"

# Both connectors log in the same built-in person without a password. Dex makes
# the subject from the connector and the person, so these are two people.
cat > "$lab/dex/config.yaml" <<EOF
issuer: $issuer
storage: { type: memory }
web: { http: 127.0.0.1:5556 }
oauth2: { skipApprovalScreen: true }
connectors:
  - { type: mockCallback, id: first, name: First }
  - { type: mockCallback, id: second, name: Second }
staticClients:
  - id: $client
    name: Sacty
    secret: $(cat "$lab/run/client/secret")
    redirectURIs: ["$origin/oauth2/callback"]
  - id: subject-check
    name: Subject check
    secret: $(cat "$lab/check/secret")
    redirectURIs: ["https://check.example.test/callback"]
EOF

cp examples/oidc/oauth2-proxy.cfg "$lab/etc/oauth2-proxy.cfg"
# Only discovery is replaced, because the issuer has no HTTPS address here. The
# browser uses the public address and the proxy uses the loopback.
awk -v "issuer=$issuer" -v "internal=$internal" '
  { print }
  /^    provider: oidc$/ {
    print "    loginURL: " issuer "/auth"
    print "    redeemURL: " internal "/token"
  }
  /^      issuerURL: / {
    print "      skipDiscovery: true"
    print "      jwksURL: " internal "/keys"
  }
' examples/oidc/alpha.yaml > "$lab/etc/alpha.yaml"

docker image inspect --format '{{.Id}}' "$proxy"
user=$(id -u):$(id -g)
start() {
  role=$1
  shift
  network=container:$name-$owner
  if [ "$role" = "$owner" ]; then network=none; fi
  docker run -d --name "$name-$role" --pull=never --network "$network" --user "$user" \
    --read-only --cap-drop ALL --security-opt no-new-privileges "$@" >/dev/null
}
# The settings are those of compose.yaml. The arguments are those of Node.js.
start_sacty() {
  start sacty -e SACTY_V2_LISTEN=127.0.0.1:8080 \
    -e "SACTY_V2_PUBLIC_ORIGIN=$origin" -e SACTY_AUTH_MODE=oidc-proxy -e "SACTY_OIDC_ISSUER=$issuer" \
    -e SACTY_PROXY_TOKEN_FILE=/run/oidc/proof/token -e SACTY_TEST_DSN \
    --mount "type=bind,src=$lab/app,dst=/app,readonly" \
    --mount "type=bind,src=$lab/run/proof,dst=/run/oidc/proof,readonly" \
    "$node" node "$@"
}
probe() {
  docker run --rm --name "$name-probe" --pull=never --network "container:$name-$owner" --user "$user" \
    --read-only --cap-drop ALL --security-opt no-new-privileges \
    -e "SACTY_V2_PUBLIC_ORIGIN=$origin" -e "SACTY_OIDC_ISSUER=$issuer" \
    --mount "type=bind,src=$PWD/scripts/oidc/login,dst=/login,readonly" \
    --mount "type=bind,src=$lab/check,dst=/run/check,readonly" \
    --mount "type=bind,src=$lab/state,dst=/run/state" \
    "$node" node "$@" || fail 'ログインの試験に失敗しました'
}

unset SACTY_TEST_DSN
if [ "$mode" = gate ]; then
  node_modules/.bin/tsx scripts/oidc/login/bundle.ts "$lab/app/app.mjs"
  set -- /app/app.mjs
else
  # The same layout as in the repository, so that the program finds the console.
  cp bin/sacty-control "$lab/app/bin/"
  cp -R apps/web/out "$lab/app/apps/web/"
  # Requests are accepted without a repository. The container has no Docker to find
  # the image with, so each one stops before any work and waits for a person. The
  # key is never read.
  cat > "$lab/app/sacty-v2.yaml" <<'EOF'
version: 1
database: { driver: postgres, dsn: 'env:SACTY_TEST_DSN' }
defaults: { backend: absent }
projects:
  notes: { source: notes }
providers:
  codex: { auth: { mode: api-key, secret: 'env:SACTY_TEST_KEY' } }
backends:
  absent: { kind: docker, image: 'sacty.invalid/worker' }
EOF
  set -- /app/bin/sacty-control -config /app/sacty-v2.yaml serve

  password=$(openssl rand -hex 16)
  # Behind OIDC, Sacty starts only with a shared database.
  export SACTY_TEST_DSN="postgres://sacty:$password@127.0.0.1:5432/sacty_test?sslmode=disable"
  POSTGRES_PASSWORD=$password docker run -d --name "$name-db" --pull=never --network none \
    --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD -e POSTGRES_USER=sacty -e POSTGRES_DB=sacty_test \
    "$database" >/dev/null
  # The server that only prepares the first start does not listen on TCP.
  tries=0
  until docker exec "$name-db" pg_isready -q -h 127.0.0.1 -U sacty -d sacty_test 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -le 90 ] || fail 'データベースが起動しません'
    sleep 1
  done
fi

start_sacty "$@"
start dex \
  --mount "type=bind,src=$lab/dex,dst=/etc/dex,readonly" \
  --entrypoint /usr/local/bin/dex "$dex" serve /etc/dex/config.yaml
start proxy \
  -e "SACTY_OIDC_ISSUER=$issuer" -e "SACTY_OIDC_CLIENT_ID=$client" \
  -e "OAUTH2_PROXY_REDIRECT_URL=$origin/oauth2/callback" \
  --mount "type=bind,src=$lab/etc,dst=/etc/oidc,readonly" \
  --mount "type=bind,src=$lab/run,dst=/run/oidc,readonly" \
  "$proxy" --config=/etc/oidc/oauth2-proxy.cfg --alpha-config=/etc/oidc/alpha.yaml

probe /login/probe.ts
if [ "$mode" = gate ]; then exit 0; fi

probe /login/tasks.ts register
# A new container has nothing of the old one, so everything comes from the database.
docker stop -t 20 "$name-sacty" >/dev/null
if [ "$(docker container inspect --format '{{.State.ExitCode}}' "$name-sacty")" != 0 ]; then
  fail 'Sacty が正常に終了しません'
fi
docker rm "$name-sacty" >/dev/null
start_sacty "$@"
probe /login/tasks.ts reopen
