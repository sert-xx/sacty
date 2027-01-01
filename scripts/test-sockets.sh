#!/bin/sh
# Rehearse Cloud SQL socket paths with local, network-disabled database
# containers. The client receives the socket mount, never the DB data volume.
# Needs the image of make service-image.
set -eu
umask 077
cd "$(dirname "$0")/.."

connection=example-project:asia-northeast1:sacty
password=$(openssl rand -hex 16)
root_password=$(openssl rand -hex 16)
suffix=$(openssl rand -hex 5)
# Names everything that belongs to this run, so that nothing else is removed.
run=sacty-sockets-$suffix

cleanup() {
  status=$?
  trap '' HUP INT TERM
  set +e
  docker rm -f -v "$run-client" "$run-postgres" "$run-mysql" >/dev/null 2>&1
  if [ -n "$(docker ps -aq --filter "name=$run")" ]; then
    echo "試験用のコンテナを片付けられません。名前に $run を含むコンテナを確認してください。" >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if ! docker image inspect sacty-v2-service:dev >/dev/null 2>&1; then
  echo 'sacty-v2-service:dev がありません。先に make service-image を実行してください。' >&2
  exit 1
fi

for driver in postgres mysql; do
  db=$run-$driver
  if [ "$driver" = postgres ]; then
    sockdir=/var/run/postgresql
    POSTGRES_PASSWORD="$password" docker run -d --name "$db" --network none \
      --tmpfs /var/lib/postgresql/data -v "$sockdir" -e POSTGRES_PASSWORD \
      -e POSTGRES_USER=sacty -e POSTGRES_DB=sacty_test postgres:17 >/dev/null
    mount="/cloudsql/$connection"
    SACTY_TEST_DSN="host=$mount user=sacty password=$password dbname=sacty_test sslmode=disable"
  else
    sockdir=/var/run/mysqld
    MYSQL_PASSWORD="$password" MYSQL_ROOT_PASSWORD="$root_password" docker run -d --name "$db" --network none \
      --tmpfs /var/lib/mysql -v "$sockdir" -e MYSQL_ROOT_PASSWORD -e MYSQL_USER=sacty -e MYSQL_PASSWORD \
      -e MYSQL_DATABASE=sacty_test mysql:8.4 "--socket=$sockdir/$connection" >/dev/null
    mount=/cloudsql
    SACTY_TEST_DSN="sacty:$password@unix($mount/$connection)/sacty_test?charset=utf8mb4"
  fi
  export SACTY_TEST_DSN
  volume=$(docker inspect --format "{{range .Mounts}}{{if eq .Destination \"$sockdir\"}}{{.Name}}{{end}}{{end}}" "$db")
  test -n "$volume"

  # Wait for the final server, not its temporary bootstrap process.
  tries=0
  until docker exec "$db" sh -c 'case "$(cat /proc/1/comm)" in
      postgres) pg_isready -q -h /var/run/postgresql -U sacty -d sacty_test;;
      mysqld) mysqladmin ping --socket="/var/run/mysqld/$1" --silent >/dev/null 2>&1;;
      *) exit 1;; esac' sh "$connection"; do
    tries=$((tries + 1))
    if [ "$tries" -gt 90 ]; then
      echo "$driver: データベースが起動しません" >&2
      exit 1
    fi
    sleep 1
  done

  docker run -i --rm --name "$run-client" --network none --read-only --tmpfs /tmp -e SACTY_TEST_DSN \
    --mount "type=volume,src=$volume,dst=$mount,readonly" --entrypoint sh sacty-v2-service:dev \
    -ec 'cat >/tmp/sacty-v2.yaml && exec sacty-v2 -config /tmp/sacty-v2.yaml -json list' <<YAML |
version: 1
database: {driver: $driver, dsn: 'env:SACTY_TEST_DSN'}
defaults: {context: app, backend: manager}
projects:
  app: {source: github, github: example-org/example-repo, backends: [manager], checks: [[node, --test]]}
contexts: {app: {}}
providers:
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_KEY'}}
backends:
  manager: {kind: manager, workspace: task, image: 'sacty-v2-worker:dev', base_url: 'http://127.0.0.1:4782'}
YAML
    jq -se 'length==1 and .[0]==[]' >/dev/null
  echo "$driver: 手元の Unix ソケットで接続 OK"
  docker rm -f -v "$db" >/dev/null
done
