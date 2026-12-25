#!/usr/bin/env bash
# Exercise scripts/build-report.sh against a stubbed curl; no server needed.
set -euo pipefail
cd "$(dirname "$0")/.."
script="$PWD/scripts/build-report.sh"
fixture=$(mktemp -d)
trap 'rm -r -- "$fixture"' EXIT
cd "$fixture"

export MULTICA_BUILD_REPORT_URL=http://report.test/ MULTICA_BUILD_REPORT_TOKEN=t0ken
export MULTICA_BUILD_WORKSPACE_ID=ws-1 MULTICA_BUILD_COMMIT_SHA=abc123
export MULTICA_BUILD_COMMIT_SUBJECT='fix "quoted"' MULTICA_BUILD_BRANCH=main

# curl answers from the "responses" file, one "<code> <body>" line per call,
# and records each request body in "requests", its arguments in "argv" and
# a config read from stdin in "configs".
curl() {
  local out="" body="" n
  printf '%s\n' "$*" >>argv
  while (( $# > 0 )); do
    case "$1" in
      --config) [[ $2 == - ]] && cat >>configs; shift ;;
      -o) out="$2"; shift ;;
      -X) printf '%s\n' "$3" >>urls; shift 2 ;;
      --data-binary) body="$2"; shift ;;
    esac
    shift
  done
  printf '%s\n' "$body" >>requests
  n=$(wc -l <requests)
  local line
  line=$(sed -n "${n}p" responses)
  printf '%s' "${line#* }" >"$out"
  printf '%s' "${line%% *}"
}
export -f curl

run_start() {
  : >requests
  printf '%s\n' "$@" >responses
  bash "$script" start >output 2>errors
}

# The request lets the server allocate the version and reports what it chose.
run_start '201 {"id":"b-1","workspace_id":"ws-1","version":"v0.12.3"}'
grep -qx 'VERSION=v0.12.3' output
grep -qx 'ID=b-1' output
if grep -q '"version"' requests; then exit 1; fi
grep -q '"commit_subject":"fix \\"quoted\\""' requests

# The token reaches curl through stdin, never as a command-line argument that
# other local users could read from the process list.
if grep -q t0ken argv; then exit 1; fi
grep -qx 'header = "Authorization: Bearer t0ken"' configs

# Allocation races are retried until the server accepts the build.
run_start '409 {"error":"version_taken"}' '409 {"error":"version_taken"}' \
  '201 {"id":"b-2","version":"v0.12.5"}'
[[ $(wc -l <requests) -eq 3 ]]
grep -qx 'ID=b-2' output

# Retries are bounded and a persistent conflict never fails the caller.
run_start '409 {}' '409 {}' '409 {}' '409 {}' '409 {}' '409 {}'
[[ $(wc -l <requests) -eq 5 ]]
[[ ! -s output ]]
grep -q 'start failed with HTTP 409' errors

# A server without a report token says so instead of a bare HTTP failure.
run_start '503 {"error":"build_report_disabled"}'
[[ ! -s output ]]
grep -q 'build reporting disabled; set MULTICA_BUILD_REPORT_TOKEN on the backend' errors

# Without the required settings the script stays quiet and succeeds.
: >requests
MULTICA_BUILD_REPORT_URL= bash "$script" start >output 2>/dev/null
[[ ! -s output && ! -s requests ]]

# A loopback slot URL follows the slot the proxy routes to, in both directions.
site="$fixture/site"
for live in 13080 13180; do
  : >urls
  printf '    proxy_pass http://127.0.0.1:%s;\n' "${live/80/00}" "$live" >"$site"
  for configured in 13080 13180; do
    : >requests
    printf '%s\n' '200 {}' >responses
    VERTEX_NGINX_SITE=$site MULTICA_BUILD_REPORT_URL=http://127.0.0.1:$configured \
      bash "$script" finish build-1 succeeded
  done
  [[ $(grep -c "^http://127.0.0.1:$live/api/workspaces/ws-1/build-deployments/build-1/finish$" urls) == 2 ]]
done

# Other URLs are used as configured.
: >urls
: >requests
printf '%s\n' '200 {}' >responses
VERTEX_NGINX_SITE=$site MULTICA_BUILD_REPORT_URL=http://127.0.0.1:9000 \
  bash "$script" finish build-1 failed
grep -qx 'http://127.0.0.1:9000/api/workspaces/ws-1/build-deployments/build-1/finish' urls

run_queue() {
  : >requests
  printf '%s\n' "$@" >responses
  bash "$script" queue >output 2>errors
}

# queue registers the deploy and reports the server's decision: a fresh
# record with its version, and the newest build that started for the
# supersede check.
run_queue '200 {"id":"q-1","version":"v0.12.6","deduplicated":false,"express_downgraded":false,"latest_id":"b-1","latest_head_sha":"head123","latest_commit_sha":"c123","latest_status":"succeeded","latest_version":"v0.12.5"}'
grep -qx 'ID=q-1' output
grep -qx 'VERSION=v0.12.6' output
grep -qx 'DEDUPLICATED=0' output
grep -qx 'EXPRESS_DOWNGRADED=0' output
grep -qx 'LATEST_ID=b-1' output
grep -qx 'LATEST_HEAD=head123' output
grep -qx 'LATEST_STATUS=succeeded' output
grep -qx 'http://report.test/api/workspaces/ws-1/build-deployments/queue' urls

# An express commit is flagged in the queue payload.
: >requests
printf '%s\n' '200 {"id":"q-2","version":"v0.12.7","deduplicated":false,"express_downgraded":true}' >responses
MULTICA_BUILD_IS_EXPRESS=1 bash "$script" queue >output 2>errors
grep -q '"is_express":true' requests
grep -qx 'EXPRESS_DOWNGRADED=1' output

# A commit that is building or already live is deduplicated by the server;
# the caller reports against the existing record.
run_queue '200 {"id":"b-1","version":"v0.12.3","deduplicated":true,"express_downgraded":false}'
grep -qx 'DEDUPLICATED=1' output
grep -qx 'ID=b-1' output

# A failing queue report stays quiet and never fails the caller.
run_queue '500 {"error":"boom"}'
[[ ! -s output ]]
grep -q 'queue failed with HTTP 500' errors

# latest prints the newest started build, or nothing when there is none.
run_latest() {
  : >requests
  printf '%s\n' "$@" >responses
  bash "$script" latest >output 2>errors
}
run_latest '200 {"build_deployment":{"id":"b-1","status":"succeeded","batch_head_sha":"head123","commit_sha":"c123","version":"v0.12.5"}}'
grep -qx 'LATEST_ID=b-1' output
grep -qx 'LATEST_HEAD=head123' output
grep -qx 'LATEST_VERSION=v0.12.5' output
grep -qx 'http://report.test/api/workspaces/ws-1/build-deployments/latest' urls
run_latest '200 {"build_deployment":null}'
[[ ! -s output ]]
run_latest '404 {}'
[[ ! -s output ]]

# start moves a queued record instead of creating a new one, and carries the
# batch head and commit count the bus builds.
: >requests
printf '%s\n' '200 {"id":"q-1","version":"v0.12.6"}' >responses
MULTICA_BUILD_RECORD_ID=q-1 MULTICA_BUILD_BATCH_HEAD_SHA=head123 \
  MULTICA_BUILD_BATCH_COMMIT_COUNT=3 bash "$script" start >output 2>errors
grep -qx 'ID=q-1' output
grep -q '"queued_id":"q-1"' requests
grep -q '"batch_head_sha":"head123"' requests
grep -q '"batch_commit_count":3' requests

# finish accepts superseded and names the later build that carried it live.
: >urls
: >requests
printf '%s\n' '200 {}' >responses
MULTICA_BUILD_SUPERSEDED_BY=b-1 bash "$script" finish q-1 superseded
grep -q '"status":"superseded"' requests
grep -q '"superseded_by":"b-1"' requests

# A failed finish carries the stall watchdog's reason.
: >requests
printf '%s\n' '200 {}' >responses
MULTICA_BUILD_FAILURE_REASON=build_stalled bash "$script" finish b-1 failed
grep -q '"status":"failed"' requests
grep -q '"failure_reason":"build_stalled"' requests

# A success never carries a failure reason, even when the variable lingers.
: >requests
printf '%s\n' '200 {}' >responses
MULTICA_BUILD_FAILURE_REASON=build_stalled bash "$script" finish b-1 succeeded
if grep -q failure_reason requests; then exit 1; fi

# A loopback slot URL follows the slot the proxy routes to even before the
# deploy script has decided on VERTEX_NGINX_SITE (queue time): the default
# site is read then, and the configured port keeps winning while the proxy
# still routes to it.
printf '%s\n' '  proxy_pass http://127.0.0.1:13180;' >site-13180
printf '%s\n' '  proxy_pass http://127.0.0.1:13080;' >site-13080
(
  unset VERTEX_NGINX_SITE
  export MULTICA_BUILD_REPORT_URL=http://127.0.0.1:13080/
  VERTEX_NGINX_DEFAULT_SITE=$PWD/site-13180 run_latest '200 {"build_deployment":null}'
  grep -q 'http://127.0.0.1:13180/api/workspaces/ws-1/build-deployments/latest' urls
  if grep -q '127.0.0.1:13080' urls; then echo "Slot fallback ignored the default site" >&2; exit 1; fi
  : >urls
  VERTEX_NGINX_DEFAULT_SITE=$PWD/site-13080 run_latest '200 {"build_deployment":null}'
  grep -q 'http://127.0.0.1:13080/api/workspaces/ws-1/build-deployments/latest' urls
  if grep -q '127.0.0.1:13180' urls; then echo "Slot fallback overrode the routed port" >&2; exit 1; fi
  : >urls
  VERTEX_NGINX_SITE=$PWD/site-13180 VERTEX_NGINX_DEFAULT_SITE=$PWD/site-13080 \
    run_latest '200 {"build_deployment":null}'
  grep -q 'http://127.0.0.1:13180/api/workspaces/ws-1/build-deployments/latest' urls
  # No site file at all: the configured URL is kept as is.
  : >urls
  VERTEX_NGINX_DEFAULT_SITE=$PWD/absent-site run_latest '200 {"build_deployment":null}'
  grep -q 'http://127.0.0.1:13080/api/workspaces/ws-1/build-deployments/latest' urls
)

echo "build-report tests passed"
