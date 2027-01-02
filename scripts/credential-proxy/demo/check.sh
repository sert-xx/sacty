#!/bin/sh
# A private Docker network or an isolated, disposable kind cluster. Never use a current cluster.
set -eu
cd "$(dirname "$0")/../../.."
mode=${1:-docker}
case "$mode" in docker|kind) ;; *) exit 2 ;; esac
base=${SACTY_PROBE_BASE:-node:26.15.1-bookworm-slim}
docker image inspect "$base" >/dev/null
test ! -L .local
mkdir -p .local
dir=$(mktemp -d "$PWD/.local/proxy-test.XXXXXXXX")
prefix=sacty-probe-$(date +%s)-$$
image=$prefix:trial
export KUBECONFIG="$dir/kubeconfig"
cluster=""
cleanup(){
  if [ -n "$cluster" ]; then
    kind delete cluster --name "$cluster" --kubeconfig "$KUBECONFIG" || echo "試験クラスタ $cluster の削除を確認してください" >&2
  fi
  if [ "$mode" = docker ]; then
    docker rm -f "$prefix-worker" "$prefix-proxy" >/dev/null 2>&1 || :
    docker network rm "$prefix" >/dev/null 2>&1 || :
    docker volume rm "$prefix-state" >/dev/null 2>&1 || :
  fi
  docker image rm "$image" >/dev/null 2>&1 || :
  rm -rf "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$dir/context"
node_modules/.bin/esbuild scripts/credential-proxy/demo/container.ts --bundle --target=node26 --platform=node --format=esm \
  --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" \
  --outfile="$dir/context/probe.mjs" --log-level=warning
node_modules/.bin/esbuild scripts/credential-proxy/demo/operation-probe.ts --bundle --target=node26 --platform=node --format=esm \
  --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" \
  --outfile="$dir/context/service.mjs" --log-level=warning
cp bin/sacty-runtime "$dir/context/runtime.mjs"
printf '%s\n' '#!/bin/sh' 'exec node --import=/opt/service.mjs /opt/runtime.mjs "$@"' >"$dir/context/sacty-runtime"
printf '%s\n' '#!/bin/sh' 'exec node /opt/service.mjs sidecar' >"$dir/context/sacty-proxy"
cat > "$dir/context/Dockerfile" <<'DOCKER'
ARG BASE=node:26.15.1-bookworm-slim
FROM ${BASE}
COPY --chmod=0444 probe.mjs service.mjs runtime.mjs /opt/
COPY --chmod=0555 sacty-runtime sacty-proxy /usr/local/bin/
USER 1000:1000
ENTRYPOINT ["node", "/opt/probe.mjs"]
DOCKER
docker build --network none --pull=false --build-arg "BASE=$base" -t "$image" "$dir/context" >/dev/null
if [ "$mode" = kind ]; then
  command -v kind >/dev/null
  command -v kubectl >/dev/null
  cluster=$prefix
  context=kind-$cluster
  arch=$(docker version --format '{{.Server.Arch}}')
  docker image save --platform "linux/$arch" -o "$dir/image.tar" "$image"
  kind create cluster --name "$cluster" --kubeconfig "$KUBECONFIG" --wait 120s
  kind load image-archive "$dir/image.tar" --name "$cluster"
  rm -f "$dir/image.tar"
  control(){ kubectl --kubeconfig "$KUBECONFIG" --context "$context" --namespace default "$@"; }
else
  docker network create --internal "$prefix" >/dev/null
fi

node --import tsx scripts/credential-proxy/demo/operation-test.ts "$mode" "$image" "${context:-$prefix}"
if [ "$mode" = docker ] && [ "${SACTY_PROBE_UI:-0}" = 1 ]; then
  node .tools/web/operations.mjs "$image" "$prefix"
fi
launch_proxy(){
  if [ "$mode" = kind ]; then
    control exec -i "$pod" -c proxy -- node /opt/probe.mjs proxy "$route"
  else
    docker run -i --rm --pull=never --name "$prefix-proxy" --network "container:$prefix-worker" \
      --read-only --cap-drop ALL --security-opt no-new-privileges "$image" proxy "$route"
  fi
}

work(){
  if [ "$mode" = kind ]; then
    runner=worker
    if [ "$1" = recover ]; then runner=successor; fi
    control exec "$pod" -c "$runner" -- node /opt/probe.mjs "$@" "$route"
  elif [ "$1" = recover ]; then
    docker run --rm --pull=never --network "container:$prefix-worker" --read-only \
      --cap-drop ALL --security-opt no-new-privileges --mount "type=volume,source=$prefix-state,target=/tmp" \
      "$image" recover "$route"
  else
    docker exec "$prefix-worker" node /opt/probe.mjs "$@" "$route"
  fi
}
for route in standard external disabled; do
  echo "Testing $mode / $route"
  if [ "$mode" = kind ]; then
    pod="proof-$route"
    sidecar=""
    if [ "$route" != disabled ]; then
      sidecar="    - name: proxy
      image: $image
      imagePullPolicy: Never
      args: [hold, proxy]
      securityContext: *restricted
    - name: successor
      image: $image
      imagePullPolicy: Never
      args: [hold, successor]
      volumeMounts: [{name: state, mountPath: /tmp}]
      securityContext: *restricted"
    fi
    control create -f - <<MANIFEST
apiVersion: v1
kind: Pod
metadata: {name: $pod}
spec:
  automountServiceAccountToken: false
  restartPolicy: Never
  terminationGracePeriodSeconds: 1
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    fsGroup: 1000
    seccompProfile: {type: RuntimeDefault}
  volumes:
    - name: state
      emptyDir: {medium: Memory, sizeLimit: 8Mi}
  containers:
    - name: worker
      image: $image
      imagePullPolicy: Never
      args: [hold, worker]
      volumeMounts: [{name: state, mountPath: /tmp}]
      securityContext: &restricted
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: [ALL]}
$sidecar
MANIFEST
    control wait --timeout=90s --for=condition=Ready "pod/$pod"
  else
    docker volume create "$prefix-state" >/dev/null
    docker run -d --pull=never --name "$prefix-worker" --network "$prefix" --read-only \
      --cap-drop ALL --security-opt no-new-privileges --mount "type=volume,source=$prefix-state,target=/tmp" "$image" hold worker >/dev/null
    test -z "$(docker port "$prefix-worker")"
  fi
  if [ "$route" != disabled ]; then
    node --import tsx scripts/credential-proxy/demo/send.ts --synthetic-pipe | launch_proxy >"$dir/$route.log" 2>&1 &
    peer=$!
    n=0
    until grep -q "^listening $route$" "$dir/$route.log"; do
      if ! kill -0 "$peer" 2>/dev/null || [ "$n" -ge 60 ];then
        echo '試験用 Proxy が起動しません' >&2
        exit 1
      fi
      n=$((n+1))
      sleep 1
    done
    work check >"$dir/$route.result"
    work recover >>"$dir/$route.result"
    test "$(grep -c '^PUT ' "$dir/$route.log")" -eq 1
    node "$dir/context/probe.mjs" host
    if [ "$mode" = kind ]; then
      ip=$(control get pod "$pod" -o jsonpath='{.status.podIP}')
      control run "$pod-other" --image "$image" --image-pull-policy=Never --restart=Never \
        --overrides='{"spec":{"automountServiceAccountToken":false}}' -- other "$ip"
      control wait --timeout=60s --for=jsonpath='{.status.phase}'=Succeeded "pod/$pod-other"
      control logs "$pod-other"
    else
      ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$prefix-worker")
      docker run --rm --pull=never --network "$prefix" --cap-drop ALL "$image" other "$ip"
      docker rm -f "$prefix-proxy" >/dev/null
    fi
  else
    work check >"$dir/$route.result"
  fi
  node "$dir/context/probe.mjs" clean "$dir/$route.result"
  cat "$dir/$route.result"
  if [ "$mode" = kind ]; then
    control delete pod "$pod" --wait=true --timeout=60s
  else
    docker rm -f "$prefix-worker" >/dev/null
    docker volume rm "$prefix-state" >/dev/null
  fi
  if [ "$route" != disabled ];then
    wait "$peer" || :
    node "$dir/context/probe.mjs" clean "$dir/$route.log"
    test "$(grep -c '^PUT ' "$dir/$route.log")" -eq 1
  fi
done
test "$(awk '/^PASS/{print $NF}' "$dir"/*.result|sort -u|wc -l|tr -d ' ')" = 1
echo "PASS $mode · identical tool and prompt, one confirmed update per route"
