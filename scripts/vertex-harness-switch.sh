#!/usr/bin/env bash
# Called by vertex-harness-deploy.sh with its release lock held.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${COMMIT:?missing release commit}"
site=$(readlink -e "${VERTEX_NGINX_SITE:?missing nginx site}")
services=("$@")
runtime=(-f docker-compose.selfhost.yml -f docker-compose.vertex-harness.yml)
case ${VERTEX_PERSONAL_QUERY:?missing personal query deployment mode} in
  enabled) runtime+=(-f docker-compose.vertex-harness.personal.yml) ;;
  disabled) ;;
  *) echo "Invalid personal query deployment mode" >&2; exit 1 ;;
esac
has_port() { grep -Eq "^[[:space:]]*proxy_pass http://127\.0\.0\.1:$1;" "$site"; }

if has_port 13000 && has_port 13080 && ! has_port 13100 && ! has_port 13180; then
  old=multica new=multica-green old_web=13000 old_api=13080
  export FRONTEND_PORT=13100 BACKEND_PORT=13180
  runtime+=(-f docker-compose.vertex-harness.green.yml)
elif has_port 13100 && has_port 13180 && ! has_port 13000 && ! has_port 13080; then
  old=multica-green new=multica old_web=13100 old_api=13180
  export FRONTEND_PORT=13000 BACKEND_PORT=13080
else
  echo "Unrecognized or mixed upstream ports. Leaving the site alone." >&2
  exit 1
fi

compose() { docker compose -p "$new" "${runtime[@]}" "$@"; }
probe() { curl -fsS --max-time 5 --noproxy '*' "$@"; }
origin=$(docker exec "$old-backend-1" printenv FRONTEND_ORIGIN)
origin=${origin%/}
[[ $origin =~ ^https://[a-zA-Z0-9.-]+$ ]]
public_health() { probe --resolve "${origin#https://}:443:127.0.0.1" "$origin/health"; }
previous=$(probe "http://127.0.0.1:$old_api/health")
[[ $previous == *'"status":"ok"'* && $(public_health) == "$previous" ]]
# Keep the operational entry points independent of the release directory names.
# Discover the rollback target from the running project even on the first switch.
state=${VERTEX_RELEASE_STATE:-/var/lib/multica-release}
[[ $state == /* && ! -L $state ]] || exit 1
mkdir -p -m 700 "$state"
for name in current previous; do
  if [[ -e $state/$name && ! -L $state/$name ]]; then
    echo "Refusing to overwrite $state/$name" >&2
    exit 1
  fi
done
old_dir=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$old-backend-1")
[[ $old_dir == /* && -d $old_dir ]]
docker volume inspect multica_backend_uploads >/dev/null
if [[ $new == multica-green ]]; then
  docker network inspect multica_green >/dev/null 2>&1 || docker network create multica_green
  if ! docker inspect -f '{{range $k, $_ := .NetworkSettings.Networks}}{{println $k}}{{end}}' multica-postgres-1 | grep -qx multica_green; then
    docker network connect --alias postgres multica_green multica-postgres-1
  fi
fi

# Stage edits outside sites-enabled and preserve the symlink and permissions.
tmp=$(mktemp -d "$(dirname "$site")/.multica.XXXXXXXX")
cp -p "$site" "$tmp/previous"
cp -p "$site" "$tmp/next"
sed -E "s@^([[:space:]]*proxy_pass http://127\\.0\\.0\\.1:)$old_web;@\\1$FRONTEND_PORT;@;s@^([[:space:]]*proxy_pass http://127\\.0\\.0\\.1:)$old_api;@\\1$BACKEND_PORT;@" "$site" >"$tmp/next"
live=false
modified=false
stored=false
links=
schema_before=
station_query() {
  docker exec -i multica-postgres-1 sh -c 'exec psql -XqAt -v ON_ERROR_STOP=1 -v "sessions=$1" -U "$POSTGRES_USER" -d "$POSTGRES_DB"' sh "${1:-}"
}
# The candidate's entrypoint migrates the shared database before any check
# runs, and a rollback only restores the proxy and the old containers.
# The state is the number of records and the migration applied last. The
# highest version would not do: numbers differ in width and sort as text.
schema_state() {
  station_query <<'SQL'
SELECT count(*) || ' ' || COALESCE((SELECT version FROM schema_migrations ORDER BY applied_at DESC, version DESC LIMIT 1), '')
FROM schema_migrations;
SQL
}
# A renamed migration is recorded under two names (server/cmd/migrate/README.md).
# A name added for one applied earlier keeps the earlier time and is not listed.
# One applied now has both names with the same time: list only the current name,
# which is the longer one, or the lower number where the length is the same.
applied_since() {
  station_query "$schema_since" <<'SQL'
SELECT version FROM (
  SELECT DISTINCT ON (applied_at, substring(version from '_.*')) version, applied_at
  FROM schema_migrations WHERE applied_at >= :'sessions'::timestamptz
  ORDER BY applied_at, substring(version from '_.*'), length(version) DESC, version
) AS applied ORDER BY applied_at, version;
SQL
}
recover() {
  local code=$?
  trap - EXIT
  # A second Ctrl-C must not end the rollback halfway, with the proxy still
  # pointing at the slot that failed. The waits below have their own limits.
  trap '' HUP INT TERM
  if ! "$live"; then
    echo "Release failed. Restoring $old." >&2
    local schema_after= schema_changed=false
    if [[ -n $schema_before ]]; then
      schema_after=$(schema_state 2>/dev/null) || schema_after=
      [[ $schema_after == "$schema_before" ]] || schema_changed=true
    fi
    if "$schema_changed"; then
      # The old slot now serves a schema it was never released against.
      # Report it as a distinct failure rather than a clean restore.
      echo "WARNING: $new migrated the shared database and the migrations stay applied." >&2
      if [[ -n $schema_after ]]; then
        echo "Schema was '$schema_before', now '$schema_after'. Applied:" >&2
        applied_since >&2 2>/dev/null || true
      else
        echo "Could not read schema_migrations after the failure; check it before trusting $old." >&2
      fi
      echo "$old is running on a newer schema than it shipped with." >&2
    fi
    # Keep both backends up if even restoring the proxy fails.
    if "$modified"; then
      mv "$tmp/previous" "$site"
      nginx -t
      nginx -s reload
      for ((i=0;i<20;i++)); do
        if [[ $(public_health) == "$previous" ]]; then break; fi
        sleep 0.25
      done
      [[ $(public_health) == "$previous" ]] || { echo "Rollback could not be verified" >&2; exit 1; }
    fi
    if "$stored"; then
      # A failed post-switch check may still have let editors connect.
      # Close that writer while its own persistence endpoint is alive.
      docker stop -t 30 "$new-collab-1"
      docker start "$old-collab-1"
    fi
    compose stop -t 30 "${services[@]}" || true
    if "$schema_changed"; then code=3; fi
  fi
  if [[ -n $links ]]; then rm -r -- "$links"; fi
  rm -r -- "$tmp"
  exit "$code"
}
trap recover EXIT
trap 'exit 1' INT TERM
links=$(mktemp -d "$state/.switch.XXXXXXXX")
ln -s "$old_dir" "$links/previous"
ln -s "$(pwd -P)" "$links/current"

schema_since=$(station_query <<<'SELECT now();')
schema_before=$(schema_state)
echo "==> Starting $new and checking readiness"
start_slot() {
  compose up -d --no-build --no-deps --pull never --force-recreate --wait --wait-timeout 90 "$@"
}
if [[ $new == multica-green ]]; then
  # Only the gateway (nginx) and the frontend proxy requests. Never
  # trust an entire bridge or reuse addresses assigned on an earlier run.
  start_slot frontend
  read -r gateway frontend < <(docker inspect -f '{{with index .NetworkSettings.Networks "multica_green"}}{{.Gateway}} {{.IPAddress}}{{end}}' "$new-frontend-1")
  [[ $gateway =~ ^[0-9.]+$ && $frontend =~ ^[0-9.]+$ ]]
  export VERTEX_SLOT_PROXIES="$gateway/32,$frontend/32"
  app=(backend)
  if [[ " ${services[*]} " == *" collab "* ]]; then app+=(collab); fi
  start_slot "${app[@]}"
else
  start_slot "${services[@]}"
fi
api=http://127.0.0.1:$BACKEND_PORT
web=http://127.0.0.1:$FRONTEND_PORT
probe --retry 15 --retry-delay 1 --retry-all-errors "$api/readyz"
if [[ $(schema_state) != "$schema_before" ]]; then
  echo "==> $new applied migrations to the shared database:"
  applied_since
fi
candidate=$(probe "$api/health")
[[ $candidate == *'"status":"ok"'* && $candidate == *"\"commit\":\"$COMMIT\""* && $candidate != "$previous" ]]
[[ $(probe --retry 10 --retry-delay 1 --retry-all-errors "$web/health") == "$candidate" ]]
if [[ $VERTEX_PERSONAL_QUERY == enabled ]]; then
  # General readiness does not cover the optional personal query gateway.
  if ! probe "$api/api/poisson/health" | jq -e '.configured == true' >/dev/null; then
    echo "Personal query enrollment failed on the candidate backend" >&2
    exit 1
  fi
fi
probe -o /dev/null "$web/"
if [[ " ${services[*]} " == *" collab "* ]]; then
  compose exec -T backend wget -qO- -T 5 http://collab:8095/health | grep -q '"ok":true'
fi
# A liveness check cannot tell whether the proxy is trusted. With no
# station credential, HTTPS must reach the auth gate and HTTP must not.
relay_status() {
  curl -sS --noproxy '*' --max-time 5 -o /dev/null -w '%{http_code}' "$@"
}
host=${origin#https://}
[[ $(relay_status -H "Host: $host" "$api/api/relay/connect") == 400 ]]
for endpoint in "$api" "$web"; do
  [[ $(relay_status -H "Host: $host" -H 'X-Forwarded-Proto: https' "$endpoint/api/relay/connect") == 401 ]] || {
    echo "The candidate cannot authenticate proxied HTTPS connections" >&2
    exit 1
  }
done
# Capture only the sessions attached before the cutover. A release must
# not revoke registrations or disconnect a station that already moved.
old_sessions=$(station_query <<'SQL'
SELECT COALESCE(array_agg(session_id), '{}'::uuid[])
FROM workspace_relay
WHERE revoked_at IS NULL AND session_id IS NOT NULL AND last_seen_at > now() - interval '90 seconds';
SQL
)
cmp "$site" "$tmp/previous"
modified=true
mv "$tmp/next" "$site"
nginx -t

# Only one document server may accept edits. Save all open documents
# through the old backend before the new one takes its first connection.
if [[ $(docker inspect -f '{{.State.Running}}' "$old-collab-1" 2>/dev/null || true) == true ]]; then
  [[ " ${services[*]} " == *" collab "* ]] || { echo "Active document server missing from release" >&2; exit 1; }
  stored=true
  docker stop -t 30 "$old-collab-1"
  [[ $(docker inspect -f '{{.State.ExitCode}}' "$old-collab-1") == 0 ]]
fi
nginx -s reload
for ((i=0;i<20;i++)); do
  if [[ $(public_health) == "$candidate" ]]; then break; fi
  sleep 0.25
done
[[ $(public_health) == "$candidate" ]]
sleep 3
[[ $(public_health) == "$candidate" ]]
probe "$api/readyz"
[[ $(relay_status --resolve "$host:443:127.0.0.1" "$origin/api/relay/connect") == 401 ]]
# The old process still owns these control sockets. Use the normal
# replacement signal so clients reconnect to the verified entry point now,
# independently of the lifetime of in-flight browser requests.
if [[ $old_sessions != '{}' ]]; then
  station_query "$old_sessions" <<'SQL'
SELECT pg_notify('workspace_relay_session_end', session_id::text || ':replaced')
FROM workspace_relay WHERE revoked_at IS NULL AND session_id = ANY(:'sessions'::uuid[]);
SQL
fi
mv -Tf "$links/previous" "$state/previous"
mv -Tf "$links/current" "$state/current"
live=true
echo "==> Verified $new. Draining $old."
# Old nginx workers may have accepted TLS connections whose first request
# has not arrived yet. Cover the default 60-second client header timeout.
sleep 65
[[ $(public_health) == "$candidate" ]]
docker stop -t 35 "$old-backend-1" "$old-frontend-1"
echo "Multica is running!"
