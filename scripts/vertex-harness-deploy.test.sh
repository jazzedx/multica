#!/usr/bin/env bash
# Resolve real Compose profiles and tags, but never start or replace a service.
set -euo pipefail
cd "$(dirname "$0")/.."
release=$(jq -er .version apps/web/package.json)
grep -Fxq "ARG CLI_VERSION=$release" Dockerfile
grep -Fxq "CLI_VERSION ?= $release" Makefile
grep -Fq 'CLI_VERSION: ${CLI_VERSION:-'"$release"'}' docker-compose.selfhost.build.yml
grep -Fq "version = \"$release\"" server/cmd/multica/main.go
fixture=$(mktemp -d)
trap 'rm -r -- "$fixture"' EXIT
mkdir "$fixture/scripts"
cp Dockerfile docker-compose.selfhost*.yml docker-compose.vertex-harness*.yml "$fixture"
cp scripts/vertex-harness-deploy.sh "$fixture/scripts"
cp scripts/persist-selfhost-lark-key.sh "$fixture/scripts"
chmod +x "$fixture/scripts/persist-selfhost-lark-key.sh"
cd "$fixture"
export JWT_SECRET=fixture COLLAB_SECRET=fixture MULTICA_IMAGE_TAG=test-release
export MULTICA_COLLAB_IMAGE=local/collab
export COMPOSE_PROJECT_NAME=test-deploy
# Keep a managed host's live nginx site and release lock out of the run.
unset VERTEX_NGINX_SITE
export VERTEX_NGINX_DEFAULT_SITE="$fixture/no-site"
unset MULTICA_POISSON_RUNTIME_ID MULTICA_POISSON_RUNTIME_KEY_FILE MULTICA_POISSON_RUNTIME_KEY_SOURCE

git() {
  case "$1" in
    status) return 0 ;;
    rev-parse) echo 123456789 ;;
    *) return 1 ;;
  esac
}
curl() {
  if [[ "${!#}" == */api/poisson/health ]]; then
    echo personal-health >>calls
    [[ "${fail_at:-}" != personal ]] && echo '{"configured":true}'
  else
    echo backend-health >>calls
  fi
}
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
      command docker compose "${files[@]}" config --format json > "$1.json"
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

# Build reporting: the token comes from the backend settings Compose resolves,
# the URL, workspace and repository from .env, and a shell value wins. Compose
# is stubbed here so only the deploy script's own pickup is under test.
(
  docker() {
    [[ "$1" == compose ]] || return 1
    shift
    while [[ "$1" == -f ]]; do shift 2; done
    case "$1 ${2:-} ${3:-}" in
      "config --format json")
        echo '{"services":{"backend":{"environment":{"MULTICA_BUILD_REPORT_TOKEN":"backend-token"}}}}' ;;
      "config --services ") printf 'backend\nfrontend\n' ;;
      build*|up*) ;;
      *) return 1 ;;
    esac
  }
  export -f docker
  cat >scripts/build-report.sh <<'REPORT'
#!/usr/bin/env bash
[[ $1 == start ]] || exit 0
env | grep '^MULTICA_BUILD_' | sort >report.env
REPORT
  chmod +x scripts/build-report.sh
  printf '%s\n' 'MULTICA_BUILD_WORKSPACE_ID="ws-env"' "MULTICA_BUILD_REPOSITORY_ID='repo-env'" >.env
  unset MULTICA_BUILD_REPORT_TOKEN MULTICA_BUILD_REPORT_URL MULTICA_BUILD_WORKSPACE_ID MULTICA_BUILD_REPOSITORY_ID
  run_deploy ""
  grep -qx 'MULTICA_BUILD_REPORT_TOKEN=backend-token' report.env
  grep -qx 'MULTICA_BUILD_REPORT_URL=http://127.0.0.1:13080' report.env
  grep -qx 'MULTICA_BUILD_WORKSPACE_ID=ws-env' report.env
  grep -qx 'MULTICA_BUILD_REPOSITORY_ID=repo-env' report.env
  echo 'MULTICA_BUILD_REPORT_URL=http://report.test' >>.env
  MULTICA_BUILD_REPOSITORY_ID=repo-shell run_deploy ""
  grep -qx 'MULTICA_BUILD_REPORT_URL=http://report.test' report.env
  grep -qx 'MULTICA_BUILD_REPOSITORY_ID=repo-shell' report.env
  rm scripts/build-report.sh .env report.env
)

run_deploy ""
jq -e --arg version "$release-vtx.123456789" '
  .services.backend.build.args.VERSION == $version and
  .services.backend.build.args.CLI_VERSION == $version and
  .services.frontend.build.args.NEXT_PUBLIC_APP_VERSION == $version
' build.json >/dev/null
grep -qx 'build backend frontend' calls
grep -q '^up .* --no-deps .* --wait .* backend frontend$' calls
if grep -q 'collab' calls; then exit 1; fi
cmp build.images up.images
check_keys() {
  jq -e --argjson count "$1" --arg key "$fixture/runtime-key" '
    [.services | to_entries[] | .key as $service | .value.volumes[]?
      | select(.target == "/run/secrets/multica-poisson-runtime-key" or .source == $key)
      | {service: $service, mount: .}]
    | length == $count and all(.[]; .service == "backend" and .mount.type == "bind"
        and .mount.source == $key and .mount.target == "/run/secrets/multica-poisson-runtime-key"
        and .mount.read_only and .mount.bind.create_host_path == false)
  ' "$2" >/dev/null
}
check_keys 0 up.json
if grep -q '^personal-health' calls; then exit 1; fi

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

export MULTICA_POISSON_RUNTIME_ID=12345678-1234-4234-8234-123456789abc
if run_deploy collab || [[ -s calls ]]; then echo "Accepted partial enrollment"; exit 1; fi
export MULTICA_POISSON_RUNTIME_KEY_FILE=/run/secrets/multica-poisson-runtime-key
if run_deploy collab || [[ -s calls ]]; then echo "Accepted missing host path"; exit 1; fi
export MULTICA_POISSON_RUNTIME_KEY_SOURCE="$fixture/runtime-key"
printf '%064d\n' 1 > "$MULTICA_POISSON_RUNTIME_KEY_SOURCE"
chmod 600 "$MULTICA_POISSON_RUNTIME_KEY_SOURCE"
MIRROR=1 run_deploy collab
check_keys 1 up.json
check_keys 1 build.json
grep -q '^personal-health' calls
if run_deploy collab personal || grep -q 'Multica is running' output; then
  echo "Ignored unavailable personal query service"
  exit 1
fi
echo "Deployment profile, image and failure checks passed"
