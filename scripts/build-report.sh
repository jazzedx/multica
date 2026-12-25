#!/usr/bin/env bash
# Report build queueing, start and finish to the Multica build_deployments API.
#
# Usage:
#   scripts/build-report.sh queue
#   scripts/build-report.sh latest
#   scripts/build-report.sh start
#   scripts/build-report.sh finish <id> <succeeded|failed|superseded>
#
# Required environment:
#   MULTICA_BUILD_REPORT_URL         base URL, e.g. https://multica.example.com
#                                    or a loopback slot such as http://127.0.0.1:13080
#   MULTICA_BUILD_REPORT_TOKEN       shared token (MULTICA_BUILD_REPORT_TOKEN on the server)
#   MULTICA_BUILD_WORKSPACE_ID       workspace that owns the build records
# Optional environment:
#   MULTICA_BUILD_IMAGE, MULTICA_BUILD_ENVIRONMENT, MULTICA_BUILD_TRIGGERED_BY,
#   MULTICA_BUILD_COMMIT_SHA, MULTICA_BUILD_COMMIT_SUBJECT, MULTICA_BUILD_COMMIT_AUTHOR, MULTICA_BUILD_BRANCH,
#   MULTICA_BUILD_REPOSITORY_ID (a repository configured in the workspace)
#   Deploy-bus reporting:
#   MULTICA_BUILD_IS_EXPRESS         1 when the commit skips the merge window
#   MULTICA_BUILD_RECORD_ID          id of the queued record that `start` moves
#                                    to building
#   MULTICA_BUILD_BATCH_HEAD_SHA, MULTICA_BUILD_BATCH_COMMIT_COUNT
#                                    what the bus builds and how many commits
#                                    it carries past the previous build
#   MULTICA_BUILD_BATCH_COMMITS      JSON array of {sha, author, subject} objects
#                                    for the board's hover over the +N badge
#   MULTICA_BUILD_SUPERSEDED_BY      id of the later build that carried this
#                                    one live (with finish ... superseded)
#
# `queue` prints ID=/VERSION=/DEDUPLICATED=/EXPRESS_DOWNGRADED=/LATEST_ID=/
# LATEST_HEAD=/LATEST_COMMIT_SHA=/LATEST_STATUS= lines; `latest` prints LATEST_ID=/LATEST_HEAD=/LATEST_STATUS=/
# LATEST_VERSION= lines. `start` keeps printing VERSION=/ID=.
#
# A loopback slot URL (port 13080 or 13180) follows the slot the proxy
# currently routes to, since a blue/green switch stops the other one between
# queueing and finishing. The site may not be decided yet when a deploy queues
# (it is exported only once the cutover block starts), so the default site is
# consulted when VERTEX_NGINX_SITE is unset, and the configured port keeps
# winning while the proxy still routes to it.
#
# When any required variable is missing the script prints a notice to stderr and
# exits 0, so deploys without reporting configured keep working. Reporting
# failures never fail the caller either: warnings go to stderr and the exit
# status stays 0.
set -euo pipefail

missing=()
for name in MULTICA_BUILD_REPORT_URL MULTICA_BUILD_REPORT_TOKEN MULTICA_BUILD_WORKSPACE_ID; do
  if [[ -z ${!name:-} ]]; then
    missing+=("$name")
  fi
done
if (( ${#missing[@]} > 0 )); then
  echo "build-report: ${missing[*]} not set; skipping build report" >&2
  exit 0
fi

BASE_URL="${MULTICA_BUILD_REPORT_URL%/}"
if [[ $BASE_URL =~ ^http://127\.0\.0\.1:(13080|13180)$ ]]; then
  site=${VERTEX_NGINX_SITE:-${VERTEX_NGINX_DEFAULT_SITE:-/etc/nginx/sites-enabled/multica}}
  for port in "${BASH_REMATCH[1]}" 13080 13180; do
    if grep -Eq "^[[:space:]]*proxy_pass http://127\.0\.0\.1:$port;" "$site" 2>/dev/null; then
      BASE_URL="http://127.0.0.1:$port"
      break
    fi
  done
fi
WORKSPACE_ID="$MULTICA_BUILD_WORKSPACE_ID"

json_escape() {
  local s=${1-}
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/ }
  s=${s//$'\r'/ }
  s=${s//$'\t'/ }
  printf '%s' "$s"
}

# auth_config prints the token headers as a curl config. curl reads it from
# stdin, so the token never shows up in the process list the way a -H
# argument would.
auth_config() {
  local token=${MULTICA_BUILD_REPORT_TOKEN//[$'\r\n']/}
  token=${token//\\/\\\\}
  token=${token//\"/\\\"}
  printf 'header = "Authorization: Bearer %s"\nheader = "X-Build-Token: %s"\n' "$token" "$token"
}

# http_post <url> <body> <output-file> -> prints the HTTP status code ("000" on
# transport failure). Never fails the script.
http_post() {
  local url="$1" body="$2" out="$3" code
  code=$(curl -sS --max-time 20 -o "$out" -w '%{http_code}' -X POST "$url" \
    --config - \
    -H "Content-Type: application/json" \
    --data-binary "$body" 2>/dev/null <<<"$(auth_config)") || code="000"
  # curl can print a code even when it exits non-zero (e.g. timeout); only
  # numeric codes are meaningful.
  if [[ ! $code =~ ^[0-9]{3}$ ]]; then
    code="000"
  fi
  printf '%s' "$code"
}

# http_get <url> <output-file> -> prints the HTTP status code, same contract
# as http_post.
http_get() {
  local url="$1" out="$2" code
  code=$(curl -sS --max-time 20 -o "$out" -w '%{http_code}' -X GET "$url" \
    --config - 2>/dev/null <<<"$(auth_config)") || code="000"
  if [[ ! $code =~ ^[0-9]{3}$ ]]; then
    code="000"
  fi
  printf '%s' "$code"
}

trim_file() {
  tr -d '\r\n' <"$1" 2>/dev/null || true
}

json_string_field() {
  # json_string_field <file> <field>
  local file="$1" field="$2"
  sed -n "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$file" | head -n 1
}

json_bool_field() {
  # json_bool_field <file> <field> -> true or false
  local file="$1" field="$2"
  sed -n "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\(true\|false\).*/\1/p" "$file" | head -n 1
}

is_true() {
  [[ ${1:-} =~ ^(1|true|TRUE|True)$ ]]
}

resolve_commit_sha() {
  if [[ -n ${MULTICA_BUILD_COMMIT_SHA:-} ]]; then
    printf '%s' "$MULTICA_BUILD_COMMIT_SHA"
  else
    git rev-parse HEAD 2>/dev/null || true
  fi
}

resolve_branch() {
  if [[ -n ${MULTICA_BUILD_BRANCH:-} ]]; then
    printf '%s' "$MULTICA_BUILD_BRANCH"
  else
    git rev-parse --abbrev-ref HEAD 2>/dev/null || true
  fi
}

resolve_commit_subject() {
  if [[ -n ${MULTICA_BUILD_COMMIT_SUBJECT:-} ]]; then
    printf '%s' "$MULTICA_BUILD_COMMIT_SUBJECT"
  else
    git log -1 --format=%s 2>/dev/null || true
  fi
}

resolve_commit_author() {
  if [[ -n ${MULTICA_BUILD_COMMIT_AUTHOR:-} ]]; then
    printf '%s' "$MULTICA_BUILD_COMMIT_AUTHOR"
  else
    git log -1 --format=%an 2>/dev/null || true
  fi
}

# start_body omits the version so the server allocates the next free one for
# the current month (MAX(seq)+1). Extra deploy-bus fields arrive as a
# comma-prefixed argument spliced in before the closing brace.
start_body() {
  local extra="${1:-}" repo_part="" express_part="" record_part="" batch_part=""
  if [[ -n ${MULTICA_BUILD_REPOSITORY_ID:-} ]]; then
    repo_part=",\"repository_id\":\"$(json_escape "$MULTICA_BUILD_REPOSITORY_ID")\""
  fi
  if is_true "${MULTICA_BUILD_IS_EXPRESS:-}"; then
    express_part=',"is_express":true'
  fi
  if [[ -n ${MULTICA_BUILD_RECORD_ID:-} ]]; then
    record_part=",\"queued_id\":\"$(json_escape "$MULTICA_BUILD_RECORD_ID")\""
  fi
  if [[ -n ${MULTICA_BUILD_BATCH_HEAD_SHA:-} ]]; then
    batch_part+=",\"batch_head_sha\":\"$(json_escape "$MULTICA_BUILD_BATCH_HEAD_SHA")\""
  fi
  if [[ ${MULTICA_BUILD_BATCH_COMMIT_COUNT:-} =~ ^[0-9]+$ ]]; then
    batch_part+=",\"batch_commit_count\":$MULTICA_BUILD_BATCH_COMMIT_COUNT"
  fi
  # The commit list arrives as JSON the deploy script built with jq; only
  # pass it through when it really is a JSON array.
  if [[ -n ${MULTICA_BUILD_BATCH_COMMITS:-} ]] &&
    jq -e 'type == "array"' >/dev/null 2>&1 <<<"$MULTICA_BUILD_BATCH_COMMITS"; then
    batch_part+=",\"batch_commits\":$MULTICA_BUILD_BATCH_COMMITS"
  fi
  printf '{"commit_sha":"%s","commit_subject":"%s","commit_author":"%s","branch":"%s","image":"%s","environment":"%s","triggered_by":"%s"%s%s%s%s%s}' \
    "$(json_escape "$(resolve_commit_sha)")" \
    "$(json_escape "$(resolve_commit_subject)")" \
    "$(json_escape "$(resolve_commit_author)")" \
    "$(json_escape "$(resolve_branch)")" \
    "$(json_escape "${MULTICA_BUILD_IMAGE:-}")" \
    "$(json_escape "${MULTICA_BUILD_ENVIRONMENT:-}")" \
    "$(json_escape "${MULTICA_BUILD_TRIGGERED_BY:-}")" \
    "$repo_part" "$express_part" "$record_part" "$batch_part" "$extra"
}

# cmd_queue registers a deploy on the bus before it waits for the release
# lock: the server dedups a commit that is building or already live, throttles
# express to one ride per author per 30 minutes, and returns the newest build
# that started so the caller can tell whether a later bus already carried it.
cmd_queue() {
  local tmpdir body response_file code
  tmpdir=$(mktemp -d)
  trap 'rm -rf -- "$tmpdir"' RETURN
  response_file="$tmpdir/response.json"
  : >"$response_file"
  body=$(start_body)

  code=$(http_post "${BASE_URL}/api/workspaces/${WORKSPACE_ID}/build-deployments/queue" "$body" "$response_file")
  if [[ $code == "503" && $(json_string_field "$response_file" error) == "build_report_disabled" ]]; then
    echo "build-report: the server has build reporting disabled; set MULTICA_BUILD_REPORT_TOKEN on the backend" >&2
    return 0
  fi
  if [[ $code != "200" ]]; then
    echo "build-report: queue failed with HTTP ${code}: $(trim_file "$response_file")" >&2
    return 0
  fi
  printf 'ID=%s\nVERSION=%s\nDEDUPLICATED=%s\nEXPRESS_DOWNGRADED=%s\nLATEST_ID=%s\nLATEST_HEAD=%s\nLATEST_COMMIT_SHA=%s\nLATEST_STATUS=%s\n' \
    "$(json_string_field "$response_file" id)" \
    "$(json_string_field "$response_file" version)" \
    "$(is_true "$(json_bool_field "$response_file" deduplicated)" && echo 1 || echo 0)" \
    "$(is_true "$(json_bool_field "$response_file" express_downgraded)" && echo 1 || echo 0)" \
    "$(json_string_field "$response_file" latest_id)" \
    "$(json_string_field "$response_file" latest_head_sha)" \
    "$(json_string_field "$response_file" latest_commit_sha)" \
    "$(json_string_field "$response_file" latest_status)"
}

# cmd_latest prints the newest build that started, for the supersede check a
# deploy runs once it reaches the front of the line. Empty output means no
# usable build to compare against.
cmd_latest() {
  local tmpdir response_file code url
  tmpdir=$(mktemp -d)
  trap 'rm -rf -- "$tmpdir"' RETURN
  response_file="$tmpdir/response.json"
  : >"$response_file"
  url="${BASE_URL}/api/workspaces/${WORKSPACE_ID}/build-deployments/latest"
  if [[ -n ${MULTICA_BUILD_REPOSITORY_ID:-} ]]; then
    url+="?repository_id=$(json_escape "$MULTICA_BUILD_REPOSITORY_ID")"
  fi
  code=$(http_get "$url" "$response_file")
  if [[ $code != "200" ]]; then
    if [[ $code != "000" ]]; then
      echo "build-report: latest failed with HTTP ${code}: $(trim_file "$response_file")" >&2
    fi
    return 0
  fi
  if [[ $(json_string_field "$response_file" id) == "" ]]; then
    return 0
  fi
  printf 'LATEST_ID=%s\nLATEST_HEAD=%s\nLATEST_COMMIT_SHA=%s\nLATEST_STATUS=%s\nLATEST_VERSION=%s\n' \
    "$(json_string_field "$response_file" id)" \
    "$(json_string_field "$response_file" batch_head_sha)" \
    "$(json_string_field "$response_file" commit_sha)" \
    "$(json_string_field "$response_file" status)" \
    "$(json_string_field "$response_file" version)"
}

cmd_start() {
  local tmpdir body response_file code version id
  tmpdir=$(mktemp -d)
  trap 'rm -rf -- "$tmpdir"' RETURN
  response_file="$tmpdir/response.json"
  : >"$response_file"
  body=$(start_body)

  if [[ -n ${MULTICA_BUILD_RECORD_ID:-} ]]; then
    # Moving a queued record to building has no allocation race to retry: the
    # record exists, and a second start of the same record is answered 200.
    code=$(http_post "${BASE_URL}/api/workspaces/${WORKSPACE_ID}/build-deployments" "$body" "$response_file")
  else
    # The server retries its own allocation, but a 409 can still surface when
    # several builds start at once; each retry allocates afresh.
    for attempt in 1 2 3 4 5; do
      code=$(http_post "${BASE_URL}/api/workspaces/${WORKSPACE_ID}/build-deployments" "$body" "$response_file")
      [[ $code == "409" ]] || break
    done
  fi

  if [[ $code == "503" && $(json_string_field "$response_file" error) == "build_report_disabled" ]]; then
    echo "build-report: the server has build reporting disabled; set MULTICA_BUILD_REPORT_TOKEN on the backend" >&2
    return 0
  fi
  if [[ $code != "201" && $code != "200" ]]; then
    echo "build-report: start failed with HTTP ${code}: $(trim_file "$response_file")" >&2
    return 0
  fi
  id=$(json_string_field "$response_file" id)
  version=$(json_string_field "$response_file" version)
  if [[ -z $id ]]; then
    echo "build-report: start response did not include an id: $(trim_file "$response_file")" >&2
    return 0
  fi
  printf 'VERSION=%s\nID=%s\n' "$version" "$id"
}

cmd_finish() {
  local id="${1:-}" status="${2:-}" tmpdir body_file response_file code body
  if [[ -z $id || ( $status != "succeeded" && $status != "failed" && $status != "superseded" ) ]]; then
    echo "usage: $0 finish <id> <succeeded|failed|superseded>" >&2
    return 2
  fi
  tmpdir=$(mktemp -d)
  trap 'rm -rf -- "$tmpdir"' RETURN
  body_file="$tmpdir/request.json"
  response_file="$tmpdir/response.json"
  : >"$response_file"

  body="{\"status\":\"${status}\""
  if [[ -n ${MULTICA_BUILD_IMAGE:-} ]]; then
    body+=",\"image\":\"$(json_escape "$MULTICA_BUILD_IMAGE")\""
  fi
  if [[ -n ${MULTICA_BUILD_SUPERSEDED_BY:-} ]]; then
    body+=",\"superseded_by\":\"$(json_escape "$MULTICA_BUILD_SUPERSEDED_BY")\""
  fi
  if [[ $status == "failed" && -n ${MULTICA_BUILD_FAILURE_REASON:-} ]]; then
    body+=",\"failure_reason\":\"$(json_escape "$MULTICA_BUILD_FAILURE_REASON")\""
  fi
  if [[ $status == "succeeded" ]]; then
    body+=",\"deployed_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\""
  fi
  body+="}"
  printf '%s' "$body" >"$body_file"

  code=$(http_post "${BASE_URL}/api/workspaces/${WORKSPACE_ID}/build-deployments/${id}/finish" "$body" "$response_file")
  if [[ $code != "200" ]]; then
    echo "build-report: finish ${id} failed with HTTP ${code}: $(trim_file "$response_file")" >&2
  fi
  return 0
}

case "${1:-}" in
  queue)
    cmd_queue
    ;;
  latest)
    cmd_latest
    ;;
  start)
    cmd_start
    ;;
  finish)
    cmd_finish "${2:-}" "${3:-}"
    ;;
  *)
    echo "usage: $0 queue | latest | start | finish <id> <succeeded|failed|superseded>" >&2
    exit 2
    ;;
esac
