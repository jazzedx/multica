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
# and records each request body in "requests".
curl() {
  local out="" body="" n
  while (( $# > 0 )); do
    case "$1" in
      -o) out="$2"; shift ;;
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

echo "build-report tests passed"
