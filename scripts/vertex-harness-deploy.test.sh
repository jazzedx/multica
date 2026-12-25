#!/usr/bin/env bash
# Resolve real Compose profiles and tags, but never start or replace a service.
set -euo pipefail
cd "$(dirname "$0")/.."
release=$(jq -er .version apps/web/package.json)
grep -Fxq "ARG CLI_VERSION=$release" Dockerfile
grep -Fxq "CLI_VERSION ?= $release" Makefile
grep -Fq 'CLI_VERSION: ${CLI_VERSION:-'"$release"'}' docker-compose.selfhost.build.yml
grep -Fq "version = \"$release\"" server/cmd/multica/main.go
# The most commits the server accepts in one start report.
batch_commits_max=$(sed -n 's/^const buildBatchCommitsMax = \([0-9]*\)$/\1/p' server/internal/handler/build_deployment.go)
(( batch_commits_max > 0 ))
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
# Keep the host's private configuration and live nginx site out of the run.
export MULTICA_PRIVATE_CONFIG_DIR="$fixture/private"
unset VERTEX_NGINX_SITE
export VERTEX_NGINX_DEFAULT_SITE="$fixture/no-site"
unset MULTICA_POISSON_RUNTIME_ID MULTICA_POISSON_RUNTIME_KEY_FILE MULTICA_POISSON_RUNTIME_KEY_SOURCE
unset MIRROR ALPINE_MIRROR GOPROXY NPM_REGISTRY
# Every build waits for at least one watchdog poll, 60 seconds by default.
export BUILD_STALL_POLL=0.2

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
      if [[ "$1" == build ]]; then
        case "${build_on_term:-}" in
          slow) trap 'sleep 3; exit 1' TERM ;;
          ignore) trap '' TERM ;;
        esac
        sleep "${build_seconds:-0}"
      fi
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

check_direct_build() {
  jq -e '[.services[].build.args? // {} | .ALPINE_MIRROR, .GOPROXY, .NPM_REGISTRY] | all(. == null)' build.json >/dev/null
}

check_mirror_build() {
  jq -e '
    [.services |
      .backend.build.args.GOPROXY,
      (.backend, .frontend, .collab | .build.args.ALPINE_MIRROR),
      (.frontend, .collab | .build.args.NPM_REGISTRY)
    ] | all((. // "") | startswith("https://"))
  ' build.json >/dev/null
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
check_direct_build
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
check_mirror_build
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

# Deploy-bus behaviour: queue first, merge window, supersede checks, express.
# The stubbed build-report.sh answers from exported Q_* / TURN_LATEST_* values
# and stamps wall-clock times so the window length is observable.
bus_report='#!/usr/bin/env bash
case "$1" in
  queue)
    printf "QUEUE_TS=%s\n" "$(date +%s)" >>report.env
    env | grep -E "^MULTICA_BUILD_(IS_EXPRESS|COMMIT_SHA)=" | sort >>report.env
    printf "ID=%s\nVERSION=v0.12.9\nDEDUPLICATED=%s\nEXPRESS_DOWNGRADED=%s\nLATEST_ID=%s\nLATEST_HEAD=%s\nLATEST_COMMIT_SHA=\nLATEST_STATUS=%s\nLATEST_VERSION=v0.12.8\n" \
      "$Q_ID" "$Q_DEDUP" "$Q_DOWNGRADED" "$Q_LATEST_ID" "$Q_LATEST_HEAD" "$Q_LATEST_STATUS"
    ;;
  latest)
    printf "LATEST_ID=%s\nLATEST_HEAD=%s\nLATEST_COMMIT_SHA=\nLATEST_STATUS=%s\nLATEST_VERSION=v0.12.8\n" \
      "$TURN_LATEST_ID" "$TURN_LATEST_HEAD" "$TURN_LATEST_STATUS"
    ;;
  start)
    printf "START_TS=%s\n" "$(date +%s)" >>report.env
    env | grep -E "^MULTICA_BUILD_(RECORD_ID|BATCH_HEAD_SHA|BATCH_COMMIT_COUNT|BATCH_COMMITS|IS_EXPRESS)=" | sort >>report.env
    if (( $(grep -c "^START_TS=" report.env) <= ${START_LOST:-0} )); then exit 0; fi
    printf "ID=%s\nVERSION=v0.12.9\n" "$Q_ID"
    ;;
  finish)
    if [[ $3 == succeeded && -n ${FINISH_SECONDS:-} ]]; then
      echo FINISHING >>report.env
      sleep "$FINISH_SECONDS"
    fi
    if [[ -n ${MULTICA_BUILD_FAILURE_REASON:-} ]]; then printf "FAILURE_REASON=%s\n" "$MULTICA_BUILD_FAILURE_REASON" >>report.env; fi
    printf "FINISH=%s SUPERSEDED_BY=%s\n" "$2 ${3:-}" "${MULTICA_BUILD_SUPERSEDED_BY:-}" >>report.env
    ;;
esac'
git() {
  case "$1" in
    status) return 0 ;;
    rev-parse)
      case "$2" in
        origin/vertex-dev) echo "$bus_batch_head" ;;
        *) echo "$bus_trigger_sha" ;;
      esac
      ;;
    log)
      if [[ "$2" == "--format=%H%x1f%an%x1f%s" ]]; then
        printf '%s\n' "$bus_batch_log"
      else
        printf '%s\n' "$bus_commit_message"
      fi
      ;;
    fetch) return 0 ;;
    merge-base) [[ "$3" == "$bus_trigger_sha" && "$4" == "$bus_carried_head" ]] ;;
    rev-list) echo "$bus_batch_count" ;;
    checkout) return 0 ;;
    *) return 1 ;;
  esac
}
export -f git
bus_env() {
  export Q_ID=q1 Q_DEDUP=0 Q_DOWNGRADED=0 Q_LATEST_ID=late-b1 Q_LATEST_HEAD=old-head
  export TURN_LATEST_ID=turn-b1 TURN_LATEST_HEAD=old-head
  export Q_LATEST_STATUS=succeeded TURN_LATEST_STATUS=succeeded
  export bus_trigger_sha=111111111 bus_batch_head=aaabbb111 bus_commit_message='plain commit'
  export bus_batch_log=$'aaabbb111111111111111111111111111111111\x1fAda\x1ffix one'
  export bus_batch_count=3 bus_carried_head=never-carried
  export VERTEX_NGINX_SITE="$fixture/site" DEPLOY_BATCH_WINDOW=2
  export DEPLOY_DOCK_POLL=0.5 DEPLOY_DOCK_STABLE=30
  touch "$fixture/site"
  export MULTICA_BUILD_REPORT_TOKEN=bus-token MULTICA_BUILD_REPORT_URL=http://report.test \
    MULTICA_BUILD_WORKSPACE_ID=ws-1
  printf '%s\n' "$bus_report" >scripts/build-report.sh
  chmod +x scripts/build-report.sh
}
bus_case() {
  : >calls
  : >report.env
  fail_at=build COMPOSE_PROFILES=collab bash scripts/vertex-harness-deploy.sh >output || true
}

# A commit the server already knows (same SHA building or done) never builds.
(
  bus_env
  Q_DEDUP=1 bus_case
  grep -q 'already has a queued or finished build (v0.12.9)' output
  grep -qx 'MULTICA_BUILD_IS_EXPRESS=0' report.env
  if [[ -s calls ]]; then echo "Deduplicated deploy still built" >&2; exit 1; fi
  if grep -q '^START_TS=' report.env; then echo "Deduplicated deploy started a build" >&2; exit 1; fi
  if grep -q '^FINISH=' report.env; then echo "Deduplicated deploy settled another deploy's record" >&2; exit 1; fi
)

# A commit a later bus already carried live is reported superseded at queue
# time, without taking the release lock.
(
  bus_env
  Q_LATEST_HEAD=carried-head bus_carried_head=carried-head bus_case
  grep -q 'was already carried live by v0.12.8; marking superseded' output
  grep -qx 'FINISH=q1 superseded SUPERSEDED_BY=late-b1' report.env
  [[ $(grep -c '^FINISH=' report.env) == 1 ]]
  if [[ -s calls ]]; then echo "Superseded deploy still built" >&2; exit 1; fi
)

# A plain commit docks the merge window and starts the queued record with the
# batch head it will build and how many commits it carries.
(
  bus_env
  # Detect the managed site without any command-line overrides.
  VERTEX_NGINX_DEFAULT_SITE=$VERTEX_NGINX_SITE
  unset VERTEX_NGINX_SITE
  rm -f build.json
  bus_case
  check_mirror_build
  grep -q 'Docking the merge window for 2s' output
  grep -qx 'MULTICA_BUILD_RECORD_ID=q1' report.env
  grep -qx 'MULTICA_BUILD_BATCH_HEAD_SHA=aaabbb111' report.env
  grep -qx 'MULTICA_BUILD_BATCH_COMMIT_COUNT=3' report.env
  grep -qx 'MULTICA_BUILD_IS_EXPRESS=0' report.env
  # The hover list names every commit this bus carries past the last build.
  grep -Fqx 'MULTICA_BUILD_BATCH_COMMITS=[{"sha":"aaabbb111111111111111111111111111111111","author":"Ada","subject":"fix one"}]' report.env
  waited=$(( $(sed -n 's/^START_TS=//p' report.env) - $(sed -n 's/^QUEUE_TS=//p' report.env) ))
  (( waited >= 2 )) || { echo "Merge window was skipped" >&2; exit 1; }
)

# A bus that carries more commits than the server accepts in one report lists
# the newest ones, as many as the server takes, and still counts them all. With
# a longer list every start report is refused and the build is never recorded.
(
  bus_env
  bus_batch_count=$(( batch_commits_max + 50 ))
  bus_batch_log=$(for ((i = 1; i <= bus_batch_count; i++)); do printf 'sha%s\x1fAda\x1ffix %s\n' "$i" "$i"; done)
  DEPLOY_BATCH_WINDOW=0 bus_case
  grep -qx "MULTICA_BUILD_BATCH_COMMIT_COUNT=$bus_batch_count" report.env
  sed -n 's/^MULTICA_BUILD_BATCH_COMMITS=//p' report.env |
    jq -e --argjson max "$batch_commits_max" \
      'length == $max and .[0].sha == "sha1" and .[-1].sha == "sha\($max)"' >/dev/null
)

# A quiet vertex-dev departs the window early instead of waiting it out.
(
  bus_env
  DEPLOY_BATCH_WINDOW=30 DEPLOY_DOCK_POLL=0.5 DEPLOY_DOCK_STABLE=1 bus_case
  grep -q 'departing the window early' output
  waited=$(( $(sed -n 's/^START_TS=//p' report.env) - $(sed -n 's/^QUEUE_TS=//p' report.env) ))
  (( waited < 10 )) || { echo "Quiet dock waited out the window" >&2; exit 1; }
)

# A managed deployment can still opt out or override an individual mirror.
(
  bus_env
  DEPLOY_BATCH_WINDOW=0
  MIRROR=0 bus_case
  check_direct_build
  NPM_REGISTRY=https://npm.example bus_case
  jq -e '[.services.frontend, .services.collab] | all(.build.args.NPM_REGISTRY == "https://npm.example")' build.json >/dev/null
)

# An express commit skips the window and still starts the same record.
(
  bus_env
  bus_commit_message='VTX-1 【加急】 fix the outage' DEPLOY_BATCH_WINDOW=30 bus_case
  if grep -q 'Docking the merge window' output; then echo "Express waited for the window" >&2; exit 1; fi
  grep -qx 'MULTICA_BUILD_IS_EXPRESS=1' report.env
  waited=$(( $(sed -n 's/^START_TS=//p' report.env) - $(sed -n 's/^QUEUE_TS=//p' report.env) ))
  (( waited < 30 )) || { echo "Express waited for the window" >&2; exit 1; }
)

# A throttled express is downgraded and docks the window like any build.
(
  bus_env
  bus_commit_message='VTX-1 【加急】 fix the outage' Q_DOWNGRADED=1 bus_case
  grep -q 'Express downgraded: this author already used the express lane' output
  grep -q 'Docking the merge window for 2s' output
  waited=$(( $(sed -n 's/^START_TS=//p' report.env) - $(sed -n 's/^QUEUE_TS=//p' report.env) ))
  (( waited >= 2 )) || { echo "Downgraded express skipped the window" >&2; exit 1; }
)

# A commit a bus carried while this one waited for the lock is superseded at
# its turn, without ever starting a build.
(
  bus_env
  TURN_LATEST_HEAD=turn-head bus_carried_head=turn-head bus_case
  grep -q 'was carried live by v0.12.8; marking superseded' output
  grep -qx 'FINISH=q1 superseded SUPERSEDED_BY=turn-b1' report.env
  if [[ -s calls ]]; then echo "Superseded-at-turn deploy still built" >&2; exit 1; fi
  if grep -q '^START_TS=' report.env; then echo "Superseded-at-turn deploy started a build" >&2; exit 1; fi
)

# The stall watchdog. Each build attempt takes the next word of $1: "stall"
# prints a line and goes silent, a number is the exit status of a build that
# ends on its own. Prints the exit status of the deploy.
stall_case() {
  bus_env
  export build_plan=$1
  docker() {
    [[ "$1" == compose ]] || return 1
    shift
    local files=() outcome
    while [[ "$1" == -f ]]; do
      files+=("$1" "$2")
      shift 2
    done
    case "$1" in
      config) command docker compose "${files[@]}" "$@" ;;
      build)
        echo "$*" >>calls
        echo 'building'
        outcome=$(cut -d ' ' -f "$(wc -l <calls)" <<<"$build_plan")
        if [[ $outcome == stall ]]; then exec sleep 30; fi
        return "$outcome"
        ;;
      *) return 1 ;;
    esac
  }
  export -f docker
  printf '#!/usr/bin/env bash\necho switch >>report.env\n' >scripts/vertex-harness-switch.sh
  : >calls
  : >report.env
  local code=0
  BUILD_STALL_TIMEOUT=2 DEPLOY_BATCH_WINDOW=0 COMPOSE_PROFILES=collab \
    bash scripts/vertex-harness-deploy.sh >output 2>errout || code=$?
  rm scripts/vertex-harness-switch.sh
  grep -E '^(switch|FINISH|FAILURE_REASON)' report.env >outcome || true
  echo "$code"
}

# A second stalled attempt fails the deploy as build_stalled.
(
  [[ $(stall_case "stall stall") == 1 ]]
  [[ $(grep -c '^build ' calls) -eq 2 ]]
  grep -q 'Build stalled without output twice; failing the deploy' errout
  printf '%s\n' 'FAILURE_REASON=build_stalled' 'FINISH=q1 failed SUPERSEDED_BY=' | cmp - outcome
)

# A stall the retry clears does not fail the deploy.
(
  [[ $(stall_case "stall 0") == 0 ]]
  [[ $(grep -c '^build ' calls) -eq 2 ]]
  grep -q 'Retrying the build once after the stall' output
  printf '%s\n' 'switch' 'FINISH=q1 succeeded SUPERSEDED_BY=' | cmp - outcome
)

# A retry that fails on its own keeps its status and is not called a stall.
(
  [[ $(stall_case "stall 7") == 7 ]]
  [[ $(grep -c '^build ' calls) -eq 2 ]]
  echo 'FINISH=q1 failed SUPERSEDED_BY=' | cmp - outcome
)

# No exit status of a failed build is taken for a stall.
for code in 1 2; do
  [[ $(stall_case "$code") == "$code" ]]
  [[ $(grep -c '^build ' calls) -eq 1 ]]
  echo 'FINISH=q1 failed SUPERSEDED_BY=' | cmp - outcome
done
rm outcome errout

# A build that is still running when the deploy queues has not carried anything
# live yet. If it fails, the queued deploy builds at its turn.
(
  bus_env
  Q_LATEST_HEAD=carried-head Q_LATEST_STATUS=building bus_carried_head=carried-head \
    DEPLOY_BATCH_WINDOW=0 bus_case
  if grep -q 'marking superseded' output; then echo "Superseded by an unfinished build" >&2; exit 1; fi
  grep -qx 'MULTICA_BUILD_RECORD_ID=q1' report.env
  grep -q '^build ' calls
)

# If it succeeds, the queued deploy is superseded at its turn.
(
  bus_env
  Q_LATEST_HEAD=carried-head Q_LATEST_STATUS=building \
    TURN_LATEST_HEAD=carried-head bus_carried_head=carried-head bus_case
  grep -qx 'FINISH=q1 superseded SUPERSEDED_BY=turn-b1' report.env
  if [[ -s calls ]]; then echo "Superseded-at-turn deploy still built" >&2; exit 1; fi
)

# A record left building by a deploy that died cannot be a running build once
# this deploy holds the release lock.
(
  bus_env
  TURN_LATEST_HEAD=dead-head TURN_LATEST_STATUS=building bus_carried_head=dead-head \
    DEPLOY_BATCH_WINDOW=0 bus_case
  if grep -q 'marking superseded' output; then echo "Superseded by a dead build" >&2; exit 1; fi
  grep -qx 'MULTICA_BUILD_BATCH_COMMIT_COUNT=0' report.env
  grep -q '^build ' calls
)

# Without a cutover the queued record still learns which commit is built.
(
  bus_env
  unset VERTEX_NGINX_SITE
  bus_case
  grep -qx 'MULTICA_BUILD_RECORD_ID=q1' report.env
  grep -qx 'MULTICA_BUILD_BATCH_HEAD_SHA=111111111' report.env
)

# A deploy interrupted while it waits settles its queued record.
(
  bus_env
  : >calls
  : >report.env
  DEPLOY_BATCH_WINDOW=5 COMPOSE_PROFILES=collab bash scripts/vertex-harness-deploy.sh >output 2>&1 &
  deploy=$!
  for _ in $(seq 100); do
    if grep -q 'Docking the merge window' output 2>/dev/null; then break; fi
    sleep 0.1
  done
  kill -TERM "$deploy"
  if wait "$deploy"; then echo "Interrupted deploy exited cleanly" >&2; exit 1; fi
  grep -qx 'FINISH=q1 failed SUPERSEDED_BY=' report.env
  if grep -q '^START_TS=' report.env; then echo "Interrupted deploy started a build" >&2; exit 1; fi
)

# So does one killed while its build runs: nothing went live, and a record
# marked succeeded would make later deploys of the commit exit early. The build
# stops with it and the release lock is free for the next deploy at once.
(
  bus_env
  : >calls
  : >report.env
  build_seconds=61.7 BUILD_STALL_POLL=61.7 DEPLOY_BATCH_WINDOW=0 COMPOSE_PROFILES=collab \
    bash scripts/vertex-harness-deploy.sh >output 2>&1 &
  deploy=$!
  for _ in $(seq 100); do
    if grep -q '^build ' calls; then break; fi
    sleep 0.1
  done
  kill -TERM "$deploy"
  if wait "$deploy"; then echo "Killed deploy exited cleanly" >&2; exit 1; fi
  flock -n /run/lock/multica-release.lock true || { echo "Killed deploy left the release lock held" >&2; exit 1; }
  grep '^FINISH=' report.env >finishes
  echo 'FINISH=q1 failed SUPERSEDED_BY=' | cmp - finishes
  rm finishes
)

# A second signal while the build is being stopped, an impatient Ctrl-C or a
# supervisor's repeated TERM, cuts neither the stop nor the report short.
repeat_signal_case() {
  local signal=$1
  bus_env
  : >calls
  : >report.env
  # Job control: a Ctrl-C reaches the whole process group, and a background
  # job without it would ignore INT.
  set -m
  build_on_term=$2 build_seconds=61.7 BUILD_STALL_POLL=61.7 DEPLOY_BATCH_WINDOW=0 COMPOSE_PROFILES=collab \
    bash scripts/vertex-harness-deploy.sh >output 2>&1 &
  deploy=$!
  set +m
  for _ in $(seq 100); do
    if grep -q '^build ' calls; then break; fi
    sleep 0.1
  done
  # Let the build reach its sleep, past the traps it sets.
  sleep 0.5
  kill "-$signal" -- "-$deploy"
  sleep 1
  kill "-$signal" -- "-$deploy" || { echo "Deploy did not wait for its build" >&2; exit 1; }
  if wait "$deploy"; then echo "Killed deploy exited cleanly" >&2; exit 1; fi
  grep '^FINISH=' report.env >finishes || true
  echo 'FINISH=q1 failed SUPERSEDED_BY=' | cmp - finishes
  flock -n /run/lock/multica-release.lock true || { echo "Killed deploy left the release lock held" >&2; exit 1; }
  [[ $(grep -c 'Stopping the build' output) == 1 ]]
  rm finishes
}
(repeat_signal_case INT slow)
(repeat_signal_case TERM ignore)

# A deploy killed while its success report is on the way does not contradict
# it: the release is live, and the report goes on without the deploy.
(
  bus_env
  unset VERTEX_NGINX_SITE
  : >calls
  : >report.env
  FINISH_SECONDS=2 COMPOSE_PROFILES=collab bash scripts/vertex-harness-deploy.sh >output 2>&1 &
  deploy=$!
  for _ in $(seq 100); do
    if grep -q '^FINISHING' report.env; then break; fi
    sleep 0.1
  done
  kill -TERM "$deploy"
  wait "$deploy" || true
  for _ in $(seq 50); do
    if grep -q '^FINISH=q1 succeeded' report.env; then break; fi
    sleep 0.1
  done
  grep '^FINISH=' report.env >finishes
  echo 'FINISH=q1 succeeded SUPERSEDED_BY=' | cmp - finishes
  rm finishes
)

# A deploy killed during the cutover waits for the switch script, which holds
# the lock and goes on either way, and reports what became of it.
switch_signal_case() {
  bus_env
  printf '#!/usr/bin/env bash\necho switching >>report.env\nsleep 2\necho switched >>report.env\nexit %s\n' \
    "$2" >scripts/vertex-harness-switch.sh
  : >calls
  : >report.env
  DEPLOY_BATCH_WINDOW=0 COMPOSE_PROFILES=collab bash scripts/vertex-harness-deploy.sh >output 2>&1 &
  deploy=$!
  for _ in $(seq 100); do
    if grep -q '^switching' report.env; then break; fi
    sleep 0.1
  done
  kill "-$1" "$deploy"
  code=0
  wait "$deploy" || code=$?
  if (( code != $2 )); then echo "Deploy killed during a switch that returned $2 exited with $code" >&2; exit 1; fi
  grep -E '^(switched|FINISH=)' report.env >outcome
  printf '%s\n' switched "FINISH=q1 $3 SUPERSEDED_BY=" | cmp - outcome
  flock -n /run/lock/multica-release.lock true || { echo "Killed deploy left the release lock held" >&2; exit 1; }
  rm outcome scripts/vertex-harness-switch.sh
}
(switch_signal_case TERM 0 succeeded)
(switch_signal_case HUP 3 failed)

# A failed cutover fails the record and keeps the switch script's exit code.
(
  bus_env
  printf '#!/usr/bin/env bash\nexit 3\n' >scripts/vertex-harness-switch.sh
  : >report.env
  code=0
  DEPLOY_BATCH_WINDOW=0 COMPOSE_PROFILES=collab bash scripts/vertex-harness-deploy.sh >output || code=$?
  if (( code != 3 )); then echo "Failed cutover exited with $code" >&2; exit 1; fi
  grep -qx 'FINISH=q1 failed SUPERSEDED_BY=' report.env
  rm scripts/vertex-harness-switch.sh
)

# Once the build has started, its record is settled exactly once.
(
  bus_env
  DEPLOY_BATCH_WINDOW=0 bus_case
  grep -q '^build ' calls
  [[ $(grep -c '^FINISH=' report.env) == 1 ]]
  grep -qx 'FINISH=q1 failed SUPERSEDED_BY=' report.env
)

# A start report without an answer is repeated for the same record before the
# build, and once more before success when none was confirmed: the server
# refuses to mark a queued record as succeeded.
(
  bus_env
  printf '#!/usr/bin/env bash\necho switch >>report.env\n' >scripts/vertex-harness-switch.sh
  check_reports() {
    : >calls
    : >report.env
    START_LOST=$1 DEPLOY_BATCH_WINDOW=0 COMPOSE_PROFILES=collab bash scripts/vertex-harness-deploy.sh >output
    reports=$(grep -E '^(START_TS|MULTICA_BUILD_RECORD_ID|switch|FINISH)' report.env |
      sed 's/^START_TS=.*/start/' | tr '\n' ';')
    if [[ $reports != "$2" ]]; then
      echo "Unexpected reports with $1 lost start answers: $reports" >&2
      exit 1
    fi
  }
  start='start;MULTICA_BUILD_RECORD_ID=q1;'
  finish='FINISH=q1 succeeded SUPERSEDED_BY=;'
  check_reports 0 "${start}switch;$finish"
  check_reports 1 "$start${start}switch;$finish"
  check_reports 3 "$start$start${start}switch;$start$finish"
  rm scripts/vertex-harness-switch.sh
)

# Releasing the queue lock must not swallow the script's stderr: silencing on
# the `exec` line would otherwise hide every later build-report warning (a
# dead report slot, say) from the deploy log.
(
  bus_env
  mv scripts/build-report.sh scripts/build-report-bus.sh
  cat >scripts/build-report.sh <<'WRAPPER'
#!/usr/bin/env bash
[[ $1 == start ]] && echo "build-report: start failed with HTTP 000" >&2
exec bash "$(dirname "$0")/build-report-bus.sh" "$@"
WRAPPER
  chmod +x scripts/build-report.sh
  : >calls
  : >report.env
  fail_at=build COMPOSE_PROFILES=collab bash scripts/vertex-harness-deploy.sh >output 2>errout || true
  grep -q 'build-report: start failed with HTTP 000' errout
  rm -f scripts/build-report-bus.sh
)
rm -f scripts/build-report.sh report.env errout
