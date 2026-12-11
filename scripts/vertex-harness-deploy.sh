#!/usr/bin/env bash
# Build backend and web from the current checkout of vertex-dev and restart them
# on vertex-harness.poissonsoft.com. Every build gets its own version so the
# Runtimes and Relays settings can offer connected machines a remote upgrade.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "commit or stash tracked changes first; the build is stamped with HEAD" >&2
  exit 1
fi

base=$(sed -n 's/^ARG CLI_VERSION=//p' Dockerfile)
COMMIT=$(git rev-parse HEAD)
VERSION="${base}-vtx.$(git rev-parse --short=9 HEAD)"
export COMMIT VERSION CLI_VERSION="$VERSION" NEXT_PUBLIC_APP_VERSION="$VERSION" DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

build=(-f docker-compose.selfhost.yml -f docker-compose.selfhost.build.yml)
if [ "${MIRROR:-0}" = 1 ]; then
  build+=(-f docker-compose.selfhost.build.mirror.yml)
fi
echo "==> Building ${VERSION} (${COMMIT})"
docker compose "${build[@]}" build backend frontend
echo "==> Restarting backend and frontend"
# Postgres predates this Compose project here, so a dependency restart would
# collide with its container name; only the two services this build replaces.
docker compose -f docker-compose.selfhost.yml -f docker-compose.vertex-harness.yml up -d --no-build --no-deps backend frontend
bash scripts/selfhost-wait.sh build || true
curl -fsS http://127.0.0.1:13080/health && echo
