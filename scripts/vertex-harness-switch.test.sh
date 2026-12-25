#!/usr/bin/env bash
# Exercise both directions and failure recovery without a live site.
set -euo pipefail
cd "$(dirname "$0")/.."
fixture=$(mktemp -d)
trap 'rm -r -- "$fixture"' EXIT
export VERTEX_NGINX_SITE="$fixture/enabled" COMMIT=next
export site_file="$fixture/site" calls="$fixture/calls" route="$fixture/active" schema="$fixture/schema"
ln -s "$site_file" "$VERTEX_NGINX_SITE"
export VERTEX_RELEASE_STATE="$fixture/links" previous_dir="$fixture/old release"
mkdir "$VERTEX_RELEASE_STATE" "$previous_dir"

docker() {
  echo "docker $*" >>"$calls"
  case "$1" in
    inspect)
      case "$*" in
        *working_dir*) echo "$previous_dir" ;;
        *Gateway*) echo "192.0.2.1 192.0.2.5" ;;
        *Networks*) echo multica_green ;;
        *ExitCode*) echo 0 ;;
        *Running*) echo true ;;
      esac ;;
    exec)
      if [[ $2 == -i ]]; then
        local sql
        sql=$(cat)
        if [[ $sql == *pg_notify* ]]; then
          echo reconnect >>"$calls"
        elif [[ $sql == 'SELECT now();' ]]; then
          echo '2026-01-01 00:00:00+00'
        elif [[ $sql == *'applied_at >= '* ]]; then
          # Of the two names of a renamed migration only one is listed.
          [[ $sql == *'DISTINCT ON (applied_at, '* ]] || return 1
          echo 20270102030405_candidate
        elif [[ $sql == *schema_migrations* ]]; then
          # The highest version as text is an old three-digit name for good.
          [[ $sql == *'count(*)'* && $sql == *'ORDER BY applied_at DESC, version DESC LIMIT 1'* ]] || return 1
          cat "$schema"
        else
          echo '{12345678-1234-1234-1234-123456789abc}'
        fi
      else
        echo https://example.test
      fi ;;
    compose)
      if [[ "$*" == *" up "* && "$VERTEX_PERSONAL_QUERY" == enabled && "$*" != *" -f docker-compose.vertex-harness.personal.yml "* ]]; then
        return 1
      fi
      if [[ "$*" == *" up "* && "$*" == *" multica-green "* && "$*" == *" backend"* ]]; then
        [[ ${VERTEX_SLOT_PROXIES:-} == "192.0.2.1/32,192.0.2.5/32" ]] || return 1
      fi
      # The backend entrypoint migrates before compose reports the outcome.
      if [[ "$*" == *" up "* && "$*" == *" backend"* && $migrate == yes ]]; then
        echo '914 20270102030405_candidate' >"$schema"
      fi
      if [[ "$*" == *" up "* && "$failure" == up ]]; then return 1; fi
      if [[ "$*" == *" exec "* ]]; then echo '{"ok":true}'; fi
      if [[ "$*" == *" exec "* && "$failure" == collab ]]; then return 1; fi ;;
    network|volume|start|stop) ;;
    *) return 1 ;;
  esac
}
nginx() {
  echo "nginx $*" >>"$calls"
  if [[ "$1" == -t && "$failure" == syntax ]] && grep -q ":$next_web;" "$site_file"; then return 1; fi
  if [[ "$1" == -s ]]; then cp "$site_file" "$route"; fi
  # A second Ctrl-C arrives while the rollback reloads the proxy.
  if [[ "$1" == -s && "$failure" == interrupted && $(grep -c '^nginx -s' "$calls") == 2 ]]; then kill -INT $$; fi
}
curl() {
  echo "curl $*" >>"$calls"
  local url="${!#}"
  if [[ "$url" == */api/poisson/health ]]; then
    if [[ "$failure" == query ]]; then return 22; fi
    if [[ "$failure" == unconfigured ]]; then echo '{"configured":false}'; else echo '{"configured":true}'; fi
    return 0
  fi
  if [[ "$url" == */api/relay/connect ]]; then
    if [[ "$failure" == proxy && "$url" == *":$next_api/"* ]] ||
       [[ "$failure" == webproxy && "$url" == *":$next_web/"* ]]; then
      echo 400
    elif [[ "$url" == https:* || "$*" == *"X-Forwarded-Proto: https"* ]];then
      echo 401
    else
      echo 400
    fi
    return 0
  fi
  if [[ "$url" == https:* ]]; then
    if ! grep -q ":$next_web;" "$route"; then echo '{"status":"ok","commit":"old"}';return 0;fi
    if [[ "$failure" == public || "$failure" == interrupted ]]; then return 1;fi
  elif [[ "$url" == *":$next_api/readyz" && "$failure" == readiness ]]; then
    return 1
  elif [[ "$url" != *":$next_api/"* && "$url" != *":$next_web/"* ]]; then
    echo '{"status":"ok","commit":"old"}';return 0
  fi
  echo '{"status":"ok","commit":"next"}'
}
sleep() { echo "sleep $1" >>"$calls"; }
export -f docker curl nginx sleep
run_case() {
  local from=$1 old_web=13000 old_api=13080 old=multica new=multica-green
  export failure="$2" next_web=13100 next_api=13180
  export VERTEX_PERSONAL_QUERY=${3:-enabled} migrate=${4:-no}
  if [[ $from == green ]];then
    old_web=13100 old_api=13180 next_web=13000 next_api=13080 old=multica-green new=multica
  fi
  printf '    proxy_pass http://127.0.0.1:%s;\n' "$old_web" "$old_api" "$old_api" >"$site_file"
  cp "$site_file" "$route"
  : >"$calls"
  echo '913 913_current' >"$schema"
  ln -sfnT "$previous_dir" "$VERTEX_RELEASE_STATE/current"
  local code=0
  bash scripts/vertex-harness-switch.sh backend frontend collab >"$fixture/out" 2>&1 || code=$?
  if [[ $migrate == yes ]]; then
    grep -q '^20270102030405_candidate$' "$fixture/out"
  elif grep -q 'migrat' "$fixture/out"; then exit 1; fi
  if (( code == 0 )); then
    [[ -z $failure ]] || { echo "ignored $failure";exit 1; }
    [[ $(readlink "$VERTEX_RELEASE_STATE/current") == "$(pwd -P)" ]]
    [[ $(readlink "$VERTEX_RELEASE_STATE/previous") == "$previous_dir" ]]
    grep -q ":$next_web;" "$route"
    [[ $(grep -c ":$next_api;" "$route") == 2 ]]
    grep -q "^docker stop .* $old-backend-1" "$calls"
    grep -q '^reconnect$' "$calls"
    grep -q '^sleep 65$' "$calls"
    [[ $(grep -n '^reconnect$' "$calls"|cut -d: -f1) -lt $(grep -n '^sleep 65$' "$calls"|cut -d: -f1) ]]
    grep -q "^docker compose -p $new .* up .*--no-deps" "$calls"
    if [[ "$VERTEX_PERSONAL_QUERY" == enabled ]]; then
      grep -q ":$next_api/api/poisson/health" "$calls"
    elif grep -Eq 'personal.yml|/api/poisson/health' "$calls"; then exit 1; fi
    [[ $(grep -n 'readyz' "$calls"|head -1|cut -d: -f1) -lt $(grep -n '^nginx -s' "$calls"|head -1|cut -d: -f1) ]]
  else
    [[ -n $failure ]] || { cat "$fixture/out";exit 1; }
    # A rollback over migrations the candidate applied is not a clean restore.
    if [[ $migrate == yes ]]; then
      [[ $code == 3 ]] || { cat "$fixture/out"; exit 1; }
      grep -q 'running on a newer schema' "$fixture/out"
      grep -q "was '913 913_current', now '914 20270102030405_candidate'" "$fixture/out"
    else
      [[ $code != 3 ]]
    fi
    [[ $(readlink "$VERTEX_RELEASE_STATE/current") == "$previous_dir" ]]
    grep -q ":$old_web;" "$route"
    if grep -q '^reconnect$' "$calls";then exit 1;fi
    grep -q ":$old_api;" "$site_file"
    if grep -q "^docker stop .* $old-backend-1" "$calls";then exit 1;fi
    if [[ $failure == *proxy ]] && grep -q "^docker stop .* $old-collab-1" "$calls"; then exit 1; fi
    if [[ $failure == query || $failure == unconfigured ]]; then
      grep -q ":$next_api/api/poisson/health" "$calls"
      if grep -Eq "^nginx -s|^docker stop .* $old-collab-1" "$calls"; then exit 1; fi
    fi
    if [[ $failure == public || $failure == interrupted ]];then
      grep -q "^docker start $old-collab-1" "$calls"
      [[ $(grep -c '^nginx -s' "$calls") == 2 ]]
    fi
  fi
  [[ -L "$VERTEX_NGINX_SITE" ]]
  if grep -qE 'docker (stop|start).*postgres|compose .* down' "$calls";then exit 1;fi
}
for direction in blue green; do
  run_case "$direction" '' disabled
  for stage in '' up readiness collab query unconfigured proxy webproxy syntax public interrupted;do run_case "$direction" "$stage";done
  for stage in '' readiness query public;do run_case "$direction" "$stage" enabled yes;done
done
mkdir "$fixture/occupied"
touch "$fixture/occupied/current"
if VERTEX_RELEASE_STATE="$fixture/occupied" bash scripts/vertex-harness-switch.sh backend frontend collab >"$fixture/out" 2>&1; then exit 1; fi
grep -q 'Refusing to overwrite' "$fixture/out"
[[ -f $fixture/occupied/current && ! -L $fixture/occupied/current ]]
echo "Both switches and rollback checks passed"
