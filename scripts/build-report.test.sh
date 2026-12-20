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

echo "build-report tests passed"
