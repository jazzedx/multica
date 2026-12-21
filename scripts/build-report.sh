#!/usr/bin/env bash
# Report build start and finish to the Multica build_deployments API.
#
# Usage:
#   scripts/build-report.sh start
#   scripts/build-report.sh finish <id> <succeeded|failed>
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
#
# With VERTEX_NGINX_SITE set, a loopback slot URL (port 13080 or 13180) follows
# the slot the proxy currently routes to, since a blue/green switch stops the
# other one between start and finish.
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
if [[ -n ${VERTEX_NGINX_SITE:-} && $BASE_URL =~ ^http://127\.0\.0\.1:(13080|13180)$ ]]; then
  for port in 13080 13180; do
    if grep -Eq "^[[:space:]]*proxy_pass http://127\.0\.0\.1:$port;" "$VERTEX_NGINX_SITE" 2>/dev/null; then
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

trim_file() {
  tr -d '\r\n' <"$1" 2>/dev/null || true
}

json_string_field() {
  # json_string_field <file> <field>
  local file="$1" field="$2"
  sed -n "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$file" | head -n 1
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
# the current month (MAX(seq)+1).
start_body() {
  local repo_part=""
  if [[ -n ${MULTICA_BUILD_REPOSITORY_ID:-} ]]; then
    repo_part=",\"repository_id\":\"$(json_escape "$MULTICA_BUILD_REPOSITORY_ID")\""
  fi
  printf '{"commit_sha":"%s","commit_subject":"%s","commit_author":"%s","branch":"%s","image":"%s","environment":"%s","triggered_by":"%s"%s}' \
    "$(json_escape "$(resolve_commit_sha)")" \
    "$(json_escape "$(resolve_commit_subject)")" \
    "$(json_escape "$(resolve_commit_author)")" \
    "$(json_escape "$(resolve_branch)")" \
    "$(json_escape "${MULTICA_BUILD_IMAGE:-}")" \
    "$(json_escape "${MULTICA_BUILD_ENVIRONMENT:-}")" \
    "$(json_escape "${MULTICA_BUILD_TRIGGERED_BY:-}")" \
    "$repo_part"
}

cmd_start() {
  local tmpdir body response_file code version id attempt
  tmpdir=$(mktemp -d)
  trap 'rm -rf -- "$tmpdir"' RETURN
  response_file="$tmpdir/response.json"
  : >"$response_file"
  body=$(start_body)

  # The server retries its own allocation, but a 409 can still surface when
  # several builds start at once; each retry allocates afresh.
  for attempt in 1 2 3 4 5; do
    code=$(http_post "${BASE_URL}/api/workspaces/${WORKSPACE_ID}/build-deployments" "$body" "$response_file")
    [[ $code == "409" ]] || break
  done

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
  local id="${1:-}" status="${2:-}" tmpdir body_file response_file code body image_part deployed_part
  if [[ -z $id || ( $status != "succeeded" && $status != "failed" ) ]]; then
    echo "usage: $0 finish <id> <succeeded|failed>" >&2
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
  start)
    cmd_start
    ;;
  finish)
    cmd_finish "${2:-}" "${3:-}"
    ;;
  *)
    echo "usage: $0 start | finish <id> <succeeded|failed>" >&2
    exit 2
    ;;
esac
