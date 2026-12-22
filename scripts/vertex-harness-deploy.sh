#!/usr/bin/env bash
# Deploy the application services enabled in the current checkout of vertex-dev.
# Each build has a distinct version for remote upgrades of connected machines.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "commit or stash tracked changes first; the build is stamped with HEAD" >&2
  exit 1
fi

# Keep the Lark/Feishu encryption key outside replaceable checkout config and
# refuse a deployment that would make existing bindings unreadable.
export MULTICA_PRIVATE_CONFIG_DIR=${MULTICA_PRIVATE_CONFIG_DIR:-/data/workspace/multica-private-config}
scripts/persist-selfhost-lark-key.sh

base=$(sed -n 's/^ARG CLI_VERSION=//p' Dockerfile)
COMMIT=$(git rev-parse HEAD)
VERSION="${base}-vtx.$(git rev-parse --short=9 HEAD)"
DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export COMMIT VERSION DATE CLI_VERSION="$VERSION" NEXT_PUBLIC_APP_VERSION="$VERSION"

# Build-deployment reporting is optional: scripts/build-report.sh exits 0
# quietly when MULTICA_BUILD_REPORT_URL/TOKEN/WORKSPACE_ID are not set, so
# deploys without reporting configured behave exactly as before.
REPORT_ID=""
report_finish() {
  local status="$1"
  if [[ -n $REPORT_ID && -x scripts/build-report.sh ]]; then
    scripts/build-report.sh finish "$REPORT_ID" "$status" || true
    REPORT_ID=""
  fi
}
report_fail_on_exit() {
  local rc=$?
  if [[ -n $REPORT_ID ]]; then
    if (( rc == 0 )); then
      report_finish succeeded
    else
      report_finish failed
    fi
  fi
}
trap report_fail_on_exit EXIT

# Serialize the build and cutover on the managed host. Never silently
# fall back to an in-place restart when a configured site is missing.
# VERTEX_NGINX_DEFAULT_SITE only exists so tests can ignore the host's site.
default_site=${VERTEX_NGINX_DEFAULT_SITE:-/etc/nginx/sites-enabled/multica}
if [[ -n ${VERTEX_NGINX_SITE:-} || -e $default_site ]]; then
  export VERTEX_NGINX_SITE=${VERTEX_NGINX_SITE:-$default_site}
  [[ -f $VERTEX_NGINX_SITE ]]
  exec 9>/run/lock/multica-release.lock
  flock -n 9 || { echo "Another release is running" >&2; exit 1; }
  export MULTICA_IMAGE_TAG="$VERSION"
fi

runtime=(-f docker-compose.selfhost.yml -f docker-compose.vertex-harness.yml)
# Read the effective settings through Compose, including .env overrides. Do
# not load a secret mount on installations without an enrolled query host.
runtime_config=$(docker compose "${runtime[@]}" config --format json)
VERTEX_PERSONAL_QUERY=$(jq -er '
  .services.backend.environment
  | (.MULTICA_POISSON_RUNTIME_ID // "") as $id
  | (.MULTICA_POISSON_RUNTIME_KEY_FILE // "") as $file
  | if $id == "" and $file == "" then "disabled"
    elif $id != "" and $file == "/run/secrets/multica-poisson-runtime-key" then "enabled"
    else error("Incomplete personal query enrollment or unexpected key destination")
    end' <<<"$runtime_config")
export VERTEX_PERSONAL_QUERY
if [[ $VERTEX_PERSONAL_QUERY == enabled ]]; then
  runtime+=(-f docker-compose.vertex-harness.personal.yml)
fi
# Apply the runtime files last so the build uses the exact images that up
# will start, including a custom registry or tag, instead of the dev tags.
build=(-f docker-compose.selfhost.build.yml "${runtime[@]}")
if [ "${MIRROR:-0}" = 1 ]; then
  build+=(-f docker-compose.selfhost.build.mirror.yml)
fi
enabled=$(docker compose "${runtime[@]}" config --services)
services=(backend frontend)
collab_enabled=false
if grep -qx collab <<<"$enabled"; then
  services+=(collab)
  collab_enabled=true
fi

if [[ -x scripts/build-report.sh ]]; then
  # The report token is a backend setting: reuse it so the operator sets it
  # once, and report to the local backend unless told otherwise.
  if [[ -z ${MULTICA_BUILD_REPORT_TOKEN:-} ]]; then
    MULTICA_BUILD_REPORT_TOKEN=$(jq -r '.services.backend.environment.MULTICA_BUILD_REPORT_TOKEN // ""' <<<"$runtime_config")
  fi
  # The other report settings are client-side only, so Compose does not hand
  # them to the backend; read them from .env unless the shell already set them.
  for name in MULTICA_BUILD_REPORT_URL MULTICA_BUILD_WORKSPACE_ID MULTICA_BUILD_REPOSITORY_ID; do
    if [[ -z ${!name:-} && -f .env ]]; then
      printf -v "$name" '%s' "$(sed -n "s/^${name}=//p" .env | tail -n 1 | tr -d "\"'")"
    fi
  done
  if [[ -n $MULTICA_BUILD_REPORT_TOKEN ]]; then
    MULTICA_BUILD_REPORT_URL=${MULTICA_BUILD_REPORT_URL:-http://127.0.0.1:13080}
  fi
  export MULTICA_BUILD_REPORT_TOKEN MULTICA_BUILD_REPORT_URL MULTICA_BUILD_WORKSPACE_ID \
    MULTICA_BUILD_REPOSITORY_ID
  # The board's image and environment columns used to stay empty because these
  # were never set; derive them from this build so every report carries them.
  # An explicit value from the shell or .env still wins.
  MULTICA_BUILD_IMAGE=${MULTICA_BUILD_IMAGE:-${MULTICA_BUILD_IMAGE_NAME:-ghcr.io/multica-ai/multica-backend}:$VERSION}
  MULTICA_BUILD_ENVIRONMENT=${MULTICA_BUILD_ENVIRONMENT:-${MULTICA_BUILD_ENVIRONMENT_NAME:-vertex-harness}}
  export MULTICA_BUILD_IMAGE MULTICA_BUILD_ENVIRONMENT
  report_output=$(MULTICA_BUILD_COMMIT_SHA="${MULTICA_BUILD_COMMIT_SHA:-$COMMIT}" \
    scripts/build-report.sh start || true)
  REPORT_ID=$(sed -n 's/^ID=//p' <<<"$report_output" | head -n 1)
fi

echo "==> Building ${VERSION} (${COMMIT})"
docker compose "${build[@]}" build "${services[@]}"
if [[ -n ${VERTEX_NGINX_SITE:-} ]]; then
  # No exec: the EXIT trap must run so a failed cutover reports finish=failed.
  bash scripts/vertex-harness-switch.sh "${services[@]}"
  exit $?
fi

echo "==> Restarting ${services[*]}"
# Postgres predates this Compose project here, so a dependency restart would
# collide with its container name. Wait for the collab image's health check.
docker compose "${runtime[@]}" up -d --no-build --no-deps --pull never \
  --wait --wait-timeout 90 "${services[@]}"
curl -fsS --retry 30 --retry-delay 2 --retry-all-errors --max-time 5 http://127.0.0.1:13080/health
echo
if [[ $VERTEX_PERSONAL_QUERY == enabled ]]; then
  curl -fsS --noproxy '*' --max-time 5 http://127.0.0.1:13080/api/poisson/health |
    jq -e '.configured == true' >/dev/null
fi
if "$collab_enabled"; then
  docker compose "${runtime[@]}" exec -T backend wget -qO- -T 5 http://collab:8095/health
  echo
fi
echo "Multica is running!"
report_finish succeeded
