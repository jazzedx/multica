#!/usr/bin/env bash
# Deploy the application services enabled in the current checkout of vertex-dev.
# Each build has a distinct version for remote upgrades of connected machines.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "commit or stash tracked changes first; the build is stamped with HEAD" >&2
  exit 1
fi

base=$(sed -n 's/^ARG CLI_VERSION=//p' Dockerfile)
COMMIT=$(git rev-parse HEAD)
VERSION="${base}-vtx.$(git rev-parse --short=9 HEAD)"
DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export COMMIT VERSION DATE CLI_VERSION="$VERSION" NEXT_PUBLIC_APP_VERSION="$VERSION"

# Serialize the build and cutover on the managed host. Never silently
# fall back to an in-place restart when a configured site is missing.
if [[ -n ${VERTEX_NGINX_SITE:-} || -e /etc/nginx/sites-enabled/multica ]]; then
  export VERTEX_NGINX_SITE=${VERTEX_NGINX_SITE:-/etc/nginx/sites-enabled/multica}
  [[ -f $VERTEX_NGINX_SITE ]]
  exec 9>/run/lock/multica-release.lock
  flock -n 9 || { echo "Another release is running" >&2; exit 1; }
  export MULTICA_IMAGE_TAG="$VERSION"
fi

runtime=(-f docker-compose.selfhost.yml -f docker-compose.vertex-harness.yml)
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

echo "==> Building ${VERSION} (${COMMIT})"
docker compose "${build[@]}" build "${services[@]}"
if [[ -n ${VERTEX_NGINX_SITE:-} ]]; then
  exec bash scripts/vertex-harness-switch.sh "${services[@]}"
fi

echo "==> Restarting ${services[*]}"
# Postgres predates this Compose project here, so a dependency restart would
# collide with its container name. Wait for the collab image's health check.
docker compose "${runtime[@]}" up -d --no-build --no-deps --pull never \
  --wait --wait-timeout 90 "${services[@]}"
curl -fsS --retry 30 --retry-delay 2 --retry-all-errors --max-time 5 http://127.0.0.1:13080/health
echo
if "$collab_enabled"; then
  docker compose "${runtime[@]}" exec -T backend wget -qO- -T 5 http://collab:8095/health
  echo
fi
echo "Multica is running!"
