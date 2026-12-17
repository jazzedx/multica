#!/usr/bin/env bash
# Resolve real Compose profiles and tags, but never start or replace a service.
set -euo pipefail
cd "$(dirname "$0")/.."
fixture=$(mktemp -d)
trap 'rm -r -- "$fixture"' EXIT
mkdir "$fixture/scripts"
cp Dockerfile docker-compose.selfhost*.yml docker-compose.vertex-harness.yml "$fixture"
cp scripts/vertex-harness-deploy.sh "$fixture/scripts"
cd "$fixture"
export JWT_SECRET=fixture COLLAB_SECRET=fixture MULTICA_IMAGE_TAG=test-release
export MULTICA_COLLAB_IMAGE=local/collab
export COMPOSE_PROJECT_NAME=test-deploy

git() {
  case "$1" in
    status) return 0 ;;
    rev-parse) echo 123456789 ;;
    *) return 1 ;;
  esac
}
curl() { echo backend-health >>calls; }
docker() {
  [[ "$1" == compose ]] || return 1
  shift
  local files=()
  while [[ "$1" == -f ]]; do
    files+=("$1" "$2")
    shift 2
  done
  case "$1" in
    config) command docker compose "${files[@]}" "$@" ;;
    build|up)
      command docker compose "${files[@]}" config --images | sort > "$1.images"
      echo "$*" >>calls
      [[ "$1" != "${fail_at:-}" ]]
      ;;
    exec)
      echo "$*" >>calls
      [[ "${fail_at:-}" != exec ]]
      ;;
    *) return 1 ;;
  esac
}
export -f git curl docker

run_deploy() {
  : >calls
  COMPOSE_PROFILES="$1" fail_at="${2:-}" bash scripts/vertex-harness-deploy.sh >output
}

run_deploy ""
grep -qx 'build backend frontend' calls
grep -q '^up .* --no-deps .* --wait .* backend frontend$' calls
if grep -q 'collab' calls; then exit 1; fi
cmp build.images up.images

MIRROR=1 run_deploy collab
grep -qx 'build backend frontend collab' calls
grep -q '^up .* --no-deps --pull never --wait .* backend frontend collab$' calls
grep -q '^exec -T backend .*http://collab:8095/health' calls
grep -qx 'local/collab:test-release' build.images
cmp build.images up.images

for stage in build up exec; do
  if run_deploy collab "$stage" || grep -q 'Multica is running' output; then
    echo "Deployment ignored failed $stage" >&2
    exit 1
  fi
  if [[ "$stage" == build ]] && grep -q '^up ' calls; then
    echo "Deployment continued after the build failed" >&2
    exit 1
  fi
done
echo "Deployment profile, image and failure checks passed"
