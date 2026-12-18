#!/usr/bin/env bash
# Report build start and finish to the Multica build_deployments API.
#
# Usage:
#   scripts/build-report.sh start
#   scripts/build-report.sh finish <id> <succeeded|failed>
#
# Required environment:
#   MULTICA_BUILD_REPORT_URL         base URL, e.g. http://127.0.0.1:13080
#   MULTICA_BUILD_REPORT_TOKEN       shared token (MULTICA_BUILD_REPORT_TOKEN on the server)
#   MULTICA_BUILD_WORKSPACE_ID       workspace that owns the build records
# Optional environment:
#   MULTICA_BUILD_IMAGE, MULTICA_BUILD_ENVIRONMENT, MULTICA_BUILD_TRIGGERED_BY,
#   MULTICA_BUILD_COMMIT_SHA, MULTICA_BUILD_COMMIT_SUBJECT, MULTICA_BUILD_BRANCH,
#   MULTICA_BUILD_REPOSITORY_ID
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

# http_post <url> <body> <output-file> -> prints the HTTP status code ("000" on
# transport failure). Never fails the script.
http_post() {
  local url="$1" body="$2" out="$3" code
  code=$(curl -sS --max-time 20 -o "$out" -w '%{http_code}' -X POST "$url" \
    -H "Authorization: Bearer ${MULTICA_BUILD_REPORT_TOKEN}" \
    -H "X-Build-Token: ${MULTICA_BUILD_REPORT_TOKEN}" \
    -H "Content-Type: application/json" \
    --data-binary "$body" 2>/dev/null) || code="000"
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

start_body() {
  local version="$1"
  local repo_part=""
  if [[ -n ${MULTICA_BUILD_REPOSITORY_ID:-} ]]; then
    repo_part=",\"repository_id\":\"$(json_escape "$MULTICA_BUILD_REPOSITORY_ID")\""
  fi
  printf '{"version":"%s","commit_sha":"%s","commit_subject":"%s","branch":"%s","image":"%s","environment":"%s","triggered_by":"%s"%s}' \
    "$(json_escape "$version")" \
    "$(json_escape "$(resolve_commit_sha)")" \
    "$(json_escape "$(resolve_commit_subject)")" \
    "$(json_escape "$(resolve_branch)")" \
    "$(json_escape "${MULTICA_BUILD_IMAGE:-}")" \
    "$(json_escape "${MULTICA_BUILD_ENVIRONMENT:-}")" \
    "$(json_escape "${MULTICA_BUILD_TRIGGERED_BY:-}")" \
    "$repo_part"
}

cmd_start() {
  local tmpdir body_file response_file code version next_version id
  tmpdir=$(mktemp -d)
  trap 'rm -rf -- "$tmpdir"' RETURN
  body_file="$tmpdir/request.json"
  response_file="$tmpdir/response.json"
  : >"$response_file"

  local year month x
  year=$(date -u +%Y)
  month=$((10#$(date -u +%m)))
  x=$((10#$year - 2026))
  if (( x < 0 || month < 1 || month > 12 )); then
    echo "build-report: cannot derive version from date ${year}-${month}" >&2
    return 0
  fi
  version="v${x}.${month}.1"
  start_body "$version" >"$body_file"

  code=$(http_post "${BASE_URL}/api/workspaces/${WORKSPACE_ID}/build-deployments" "$(cat "$body_file")" "$response_file")
  if [[ $code == "409" ]]; then
    next_version=$(json_string_field "$response_file" next_version)
    if [[ -n $next_version ]]; then
      version="$next_version"
      start_body "$version" >"$body_file"
      code=$(http_post "${BASE_URL}/api/workspaces/${WORKSPACE_ID}/build-deployments" "$(cat "$body_file")" "$response_file")
    fi
  fi

  if [[ $code != "201" && $code != "200" ]]; then
    echo "build-report: start failed with HTTP ${code}: $(trim_file "$response_file")" >&2
    return 0
  fi
  id=$(json_string_field "$response_file" id)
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
