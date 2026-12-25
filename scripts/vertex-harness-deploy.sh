#!/usr/bin/env bash
# Deploy the application services enabled in the current checkout of vertex-dev.
# Each build has a distinct version for remote upgrades of connected machines.
# Managed sites use China mirrors for build dependencies by default. Set
# MIRROR=0 to use the upstream sources or MIRROR=1 to opt in on other hosts.
#
# Deployments run as a bus. The deploy registers itself as queued first, then
# waits for the release lock; when its turn comes it docks a merge window
# (DEPLOY_BATCH_WINDOW seconds, default 300) so commits landing meanwhile ride
# the same build, and builds origin/vertex-dev's HEAD instead of the commit
# that triggered the deploy — one bus carries everyone who docked with it. A
# commit a later bus already brought live is reported as superseded instead of
# built. A commit whose message contains 【加急】 or the trailer
# Deploy-Express: true skips the window; the server allows one express ride
# per commit author per 30 minutes and queues the rest like any other build.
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
TRIGGER_SHA=$(git rev-parse HEAD)
DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Express lane: the commit message is both trigger and audit record. Either a
# 【加急】 marker anywhere in the message or a Deploy-Express: true trailer
# skips the merge window; the server throttles to one ride per commit author
# per 30 minutes and downgrades the rest to a normal queued build.
commit_message=$(git log -1 --format=%B "$TRIGGER_SHA" 2>/dev/null || true)
IS_EXPRESS=0
if [[ $commit_message == *【加急】* ]] || grep -qiE '^Deploy-Express:[[:space:]]*true' <<<"$commit_message"; then
  IS_EXPRESS=1
fi
export MULTICA_BUILD_IS_EXPRESS=$IS_EXPRESS

# The record reports the commit that asked for the deploy, not the batch head
# the bus ends up building; the head goes out with the start report.
export MULTICA_BUILD_COMMIT_SHA=${MULTICA_BUILD_COMMIT_SHA:-$TRIGGER_SHA}
export MULTICA_BUILD_COMMIT_SUBJECT=${MULTICA_BUILD_COMMIT_SUBJECT:-$(git log -1 --format=%s "$TRIGGER_SHA" 2>/dev/null || true)}
export MULTICA_BUILD_COMMIT_AUTHOR=${MULTICA_BUILD_COMMIT_AUTHOR:-$(git log -1 --format=%an "$TRIGGER_SHA" 2>/dev/null || true)}

# Build-deployment reporting is optional: scripts/build-report.sh exits 0
# quietly when MULTICA_BUILD_REPORT_URL/TOKEN/WORKSPACE_ID are not set, so
# deploys without reporting configured behave exactly as before.
REPORT_ID=""
# The record this deploy registered on the bus, until its build starts or it is
# superseded. Never a record that belongs to another deploy.
QUEUE_ID=""
# 1 while the server has not confirmed that the queued record is building.
START_UNCONFIRMED=0
# Move a queued record to building, or create one when the id is empty, and
# print the record's id. Prints nothing when the server gave no usable answer.
report_start() {
  local output
  output=$(MULTICA_BUILD_RECORD_ID="$1" \
    MULTICA_BUILD_BATCH_HEAD_SHA="$batch_head" \
    MULTICA_BUILD_BATCH_COMMIT_COUNT="$batch_count" \
    MULTICA_BUILD_BATCH_COMMITS="${batch_commits:-}" \
    scripts/build-report.sh start || true)
  sed -n 's/^ID=//p' <<<"$output" | head -n 1
}
report_finish() {
  local status="$1" id="$REPORT_ID"
  if [[ -n $id && -x scripts/build-report.sh ]]; then
    # Give the record up before the first call. A signal during it runs the exit
    # handler, whose failed report could overtake the succeeded one and mark a
    # live release as failed for good. A report that gets lost instead leaves
    # the record open until the server treats it as stale.
    REPORT_ID=""
    # The release is live and only this report is left. A signal to the whole
    # process group would end the report itself, so it is ignored from here on.
    [[ $status != succeeded ]] || trap '' HUP INT TERM
    # The server refuses succeeded for a record that is still queued.
    if [[ $status == succeeded && $START_UNCONFIRMED == 1 ]]; then
      report_start "$id" >/dev/null || true
      START_UNCONFIRMED=0
    fi
    scripts/build-report.sh finish "$id" "$status" || true
  fi
}
# The process group of the image build while one runs.
BUILD_PID=""
# Stop a running build and everything it started, forcibly after ten seconds.
stop_build() {
  local pid=$BUILD_PID
  BUILD_PID=""
  [[ -n $pid ]] || return 0
  kill -- "-$pid" 2>/dev/null || return 0
  for _ in {1..40}; do
    sleep 0.25
    kill -0 -- "-$pid" 2>/dev/null || return 0
  done
  kill -KILL -- "-$pid" 2>/dev/null || true
}
# Success is only ever reported explicitly, once the release is verified. A
# record still open here belongs to a deploy that did not get that far. $? cannot
# tell: after a signal it holds the status of the last completed command.
report_fail_on_exit() {
  # Stopping the build can take ten seconds. Another signal meanwhile must not
  # end this handler before the build is gone and the outcome is reported.
  trap '' HUP INT TERM
  if [[ -n $BUILD_PID ]]; then
    # In a subshell: whoever read this output may have died of the same signal,
    # and writing to a closed pipe would end the handler.
    (echo "==> Stopping the build; this can take ten seconds" >&2) || true
  fi
  # A build left behind would keep the release lock it inherited, and every
  # later deploy would wait for it.
  stop_build
  if [[ -n $REPORT_ID ]]; then
    report_finish failed
  elif [[ -n $QUEUE_ID ]]; then
    # Failed or interrupted while waiting: without this the board counts a
    # waiting deploy that nobody is running.
    scripts/build-report.sh finish "$QUEUE_ID" failed || true
    QUEUE_ID=""
  fi
}
trap report_fail_on_exit EXIT

# Serialize the build and cutover on the managed host. Never silently
# fall back to an in-place restart when a configured site is missing.
# VERTEX_NGINX_DEFAULT_SITE only exists so tests can ignore the host's site.
default_site=${VERTEX_NGINX_DEFAULT_SITE:-/etc/nginx/sites-enabled/multica}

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
enabled=$(docker compose "${runtime[@]}" config --services)
services=(backend frontend)
collab_enabled=false
if grep -qx collab <<<"$enabled"; then
  services+=(collab)
  collab_enabled=true
fi

LATEST_ID=""
LATEST_HEAD=""
LATEST_STATUS=""
LATEST_VERSION=""
batch_head=""
batch_count=0
batch_commits=""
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
  # The board's environment column used to stay empty because this was never
  # set; derive it from this build so every report carries it. An explicit
  # value from the shell or .env still wins. The image is derived after the
  # bus picks its batch head, since the tag stamps what is actually built.
  MULTICA_BUILD_ENVIRONMENT=${MULTICA_BUILD_ENVIRONMENT:-${MULTICA_BUILD_ENVIRONMENT_NAME:-vertex-harness}}
  export MULTICA_BUILD_ENVIRONMENT

  if [[ -n $MULTICA_BUILD_REPORT_TOKEN ]]; then
    # Register on the bus before waiting for the release lock: the board shows
    # the wait, the server dedups and throttles, and this process learns
    # whether a later bus already carried its commit. The queue lock only
    # serializes this registration, so it is held for milliseconds.
    queue_lock=/run/lock/multica-queue.lock
    : >"$queue_lock" 2>/dev/null || queue_lock="${TMPDIR:-/tmp}/multica-queue.lock"
    # Redirections on `exec` persist for the whole script, so the stderr
    # silencing must stay scoped to the group or every later build-report
    # warning would vanish from the deploy log.
    { exec 8>"$queue_lock"; } 2>/dev/null || exec 8>/dev/null
    flock 8
    # The supersede checks compare against commits from vertex-dev, so make
    # sure they are in this checkout before comparing.
    git fetch origin vertex-dev --quiet 2>/dev/null || true
    queue_output=$(scripts/build-report.sh queue || true)
    queue_version=$(sed -n 's/^VERSION=//p' <<<"$queue_output" | head -n 1)
    deduplicated=$(sed -n 's/^DEDUPLICATED=//p' <<<"$queue_output" | head -n 1)
    # A deduplicated answer names the other deploy's record; leave it alone.
    if [[ $deduplicated != 1 ]]; then
      QUEUE_ID=$(sed -n 's/^ID=//p' <<<"$queue_output" | head -n 1)
    fi
    EXPRESS_DOWNGRADED=$(sed -n 's/^EXPRESS_DOWNGRADED=//p' <<<"$queue_output" | head -n 1)
    LATEST_ID=$(sed -n 's/^LATEST_ID=//p' <<<"$queue_output" | head -n 1)
    LATEST_HEAD=$(sed -n 's/^LATEST_HEAD=//p' <<<"$queue_output" | head -n 1)
    LATEST_STATUS=$(sed -n 's/^LATEST_STATUS=//p' <<<"$queue_output" | head -n 1)
    LATEST_VERSION=$(sed -n 's/^LATEST_VERSION=//p' <<<"$queue_output" | head -n 1)
    if [[ -z $LATEST_HEAD ]]; then
      # Older records predate batch heads; the commit they built is the next
      # best thing to compare against.
      LATEST_HEAD=$(sed -n 's/^LATEST_COMMIT_SHA=//p' <<<"$queue_output" | head -n 1)
    fi
    # Release the queue lock before the possibly long release-lock wait.
    { exec 8>&-; } 2>/dev/null || true
    if [[ $deduplicated == 1 ]]; then
      echo "==> Commit ${TRIGGER_SHA:0:9} already has a queued or finished build (${queue_version:-unknown}); nothing to do"
      exit 0
    fi
    # Only a finished build proves the commit is live. One still building may
    # fail, so this deploy stays queued and decides at its turn.
    if [[ $LATEST_STATUS == succeeded && -n $LATEST_HEAD ]] && git merge-base --is-ancestor "$TRIGGER_SHA" "$LATEST_HEAD" 2>/dev/null; then
      # A later bus already brought this commit live; do not even take the
      # release lock.
      echo "==> Commit ${TRIGGER_SHA:0:9} was already carried live by ${LATEST_VERSION:-a later build}; marking superseded"
      if [[ -n $QUEUE_ID ]]; then
        MULTICA_BUILD_SUPERSEDED_BY="$LATEST_ID" scripts/build-report.sh finish "$QUEUE_ID" superseded || true
        QUEUE_ID=""
      fi
      exit 0
    fi
    if [[ $IS_EXPRESS == 1 && $EXPRESS_DOWNGRADED == 1 ]]; then
      echo "==> Express downgraded: this author already used the express lane in the last 30 minutes"
    fi
  fi
fi

mirror_default=0
if [[ -n ${VERTEX_NGINX_SITE:-} || -e $default_site ]]; then
  export VERTEX_NGINX_SITE=${VERTEX_NGINX_SITE:-$default_site}
  [[ -f $VERTEX_NGINX_SITE ]]
  mirror_default=1
  exec 9>/run/lock/multica-release.lock
  # The queued builds board in order: wait for the running one instead of
  # failing like the pre-bus script did.
  flock 9
  if [[ -n $QUEUE_ID ]]; then
    # This deploy's turn: a newer bus may have carried its commit while it
    # waited, in which case building would ship the same thing twice.
    turn_latest_head=""
    if [[ -x scripts/build-report.sh ]]; then
      latest_output=$(scripts/build-report.sh latest || true)
      turn_latest_id=$(sed -n 's/^LATEST_ID=//p' <<<"$latest_output" | head -n 1)
      turn_latest_head=$(sed -n 's/^LATEST_HEAD=//p' <<<"$latest_output" | head -n 1)
      turn_latest_version=$(sed -n 's/^LATEST_VERSION=//p' <<<"$latest_output" | head -n 1)
      if [[ -z $turn_latest_head ]]; then
        turn_latest_head=$(sed -n 's/^LATEST_COMMIT_SHA=//p' <<<"$latest_output" | head -n 1)
      fi
      # Holding the release lock proves no other bus is running, so a build
      # still marked as building died without reporting and carried nothing.
      if [[ $(sed -n 's/^LATEST_STATUS=//p' <<<"$latest_output" | head -n 1) == building ]]; then
        turn_latest_head=""
      fi
    fi
    if [[ -n $turn_latest_head ]] && git merge-base --is-ancestor "$TRIGGER_SHA" "$turn_latest_head" 2>/dev/null; then
      echo "==> Commit ${TRIGGER_SHA:0:9} was carried live by ${turn_latest_version:-a later build}; marking superseded"
      if [[ -n ${QUEUE_ID:-} ]]; then
        MULTICA_BUILD_SUPERSEDED_BY="${turn_latest_id:-}" scripts/build-report.sh finish "$QUEUE_ID" superseded || true
        QUEUE_ID=""
      fi
      exit 0
    fi
    # Dock the merge window: commits landing while it runs ride this build.
    # Express skips the stop; a downgraded express queues like everything else.
    if [[ $IS_EXPRESS != 1 || ${EXPRESS_DOWNGRADED:-0} == 1 ]]; then
      window=${DEPLOY_BATCH_WINDOW:-300}
      [[ $window =~ ^[0-9]+$ ]] || window=300
      if (( window > 0 )); then
        echo "==> Docking the merge window for ${window}s: commits landing meanwhile ride this build"
        # Poll for new commits instead of sleeping the window away: a quiet
        # vertex-dev departs as soon as the HEAD has been stable for a while,
        # while a stream of commits keeps the bus docked to collect them.
        DOCK_POLL=${DEPLOY_DOCK_POLL:-10}
        DOCK_STABLE=${DEPLOY_DOCK_STABLE:-30}
        dock_head=$(git rev-parse origin/vertex-dev 2>/dev/null || true)
        dock_stable_since=$(date +%s)
        dock_deadline=$(( $(date +%s) + window ))
        while :; do
          (( $(date +%s) >= dock_deadline )) && break
          sleep "$DOCK_POLL"
          git fetch origin vertex-dev --quiet 2>/dev/null || true
          dock_new_head=$(git rev-parse origin/vertex-dev 2>/dev/null || true)
          dock_now=$(date +%s)
          if [[ -n $dock_new_head && $dock_new_head != "$dock_head" ]]; then
            dock_head=$dock_new_head
            dock_stable_since=$dock_now
          elif (( dock_now - dock_stable_since >= DOCK_STABLE )); then
            echo "==> vertex-dev unchanged for ${DOCK_STABLE}s; departing the window early"
            break
          fi
        done
      fi
    fi
    # Build the vertex-dev HEAD as of the end of the window, not the commit
    # that triggered the deploy.
    git fetch origin vertex-dev --quiet 2>/dev/null || true
    fetched_head=$(git rev-parse origin/vertex-dev 2>/dev/null || true)
    if [[ -n $fetched_head && $fetched_head != "$TRIGGER_SHA" ]] &&
      git checkout --quiet --detach "$fetched_head" 2>/dev/null; then
      batch_head=$fetched_head
    else
      # No reachable vertex-dev ref: build this checkout as before.
      batch_head=$TRIGGER_SHA
    fi
    if [[ -n $turn_latest_head && $turn_latest_head != "$batch_head" ]]; then
      batch_count=$(git rev-list --count "$turn_latest_head..$batch_head" 2>/dev/null || echo 0)
      # What this bus carries past the previous build, for the board's hover:
      # {sha, author, subject} objects straight from the commit range, newest
      # first. The server refuses a start report that lists more commits than
      # this (buildBatchCommitsMax); batch_count stays the true total.
      batch_commits_max=200
      batch_commits=$(git log --format='%H%x1f%an%x1f%s' "$turn_latest_head..$batch_head" 2>/dev/null |
        jq -c -R -s --argjson max "$batch_commits_max" 'split("\n") | map(select(length > 0)) | .[:$max] |
          map(split("\u001f") | {sha: .[0], author: .[1], subject: .[2]})' 2>/dev/null || true)
    fi
  fi
  COMMIT=$(git rev-parse HEAD)
  VERSION="${base}-vtx.$(git rev-parse --short=9 HEAD)"
  export MULTICA_IMAGE_TAG="$VERSION"
else
  # No cutover configured on this host: no release lock, no bus.
  COMMIT=$TRIGGER_SHA
  # The board tells a build that started from one that only waited by its head.
  batch_head=$TRIGGER_SHA
fi
VERSION=${VERSION:-"${base}-vtx.$(git rev-parse --short=9 HEAD)"}
export COMMIT VERSION DATE CLI_VERSION="$VERSION" NEXT_PUBLIC_APP_VERSION="$VERSION"
# The image tag stamps the batch head the bus actually builds.
MULTICA_BUILD_IMAGE=${MULTICA_BUILD_IMAGE:-${MULTICA_BUILD_IMAGE_NAME:-ghcr.io/multica-ai/multica-backend}:$VERSION}
export MULTICA_BUILD_IMAGE

if [[ -x scripts/build-report.sh && -n ${MULTICA_BUILD_REPORT_TOKEN:-} ]]; then
  # Move the queued record to building, or (older flow, no queue step) create
  # the record now. The board learns what the bus actually builds.
  REPORT_ID=$(report_start "$QUEUE_ID")
  # Starting the same queued record again is answered with that record, so a
  # lost report can be repeated. Without a queued record a repeat could create
  # a second one.
  if [[ -n $QUEUE_ID ]]; then
    for _ in 1 2; do
      [[ -z $REPORT_ID ]] || break
      sleep 2
      REPORT_ID=$(report_start "$QUEUE_ID")
    done
    if [[ -z $REPORT_ID ]]; then
      # From here on the build's outcome settles the queued record. The start
      # is repeated once more before a success is reported.
      REPORT_ID=$QUEUE_ID
      START_UNCONFIRMED=1
    fi
  fi
  QUEUE_ID=""
fi

# The runtime files select the exact images that up will start. The optional
# mirror overlay only changes build arguments.
build=(-f docker-compose.selfhost.build.yml "${runtime[@]}")
if [[ ${MIRROR:-$mirror_default} == 1 ]]; then
  build+=(-f docker-compose.selfhost.build.mirror.yml)
  echo "==> Using China mirror configuration for build dependencies"
fi
echo "==> Building ${VERSION} (${COMMIT})"
# A build whose output stops flowing (a stalled registry or CDN fetch) would
# hold the release lock forever: watch the build log and kill the builder when
# nothing has been written for BUILD_STALL_TIMEOUT, then retry once — a
# stalled fetch usually clears. Two stalls in a row fail the build.
BUILD_STALL_TIMEOUT=${BUILD_STALL_TIMEOUT:-900}
BUILD_STALL_POLL=${BUILD_STALL_POLL:-60}
build_log=$PWD/.deploy-build.log
# 1 when the watchdog killed the last attempt. The exit status cannot say so: a
# build that fails on its own may use any status.
build_stalled=0
run_build_under_watchdog() {
  local pid rc=0 now last_output
  # Job control gives the build a process group of its own, so that stop_build
  # reaches the processes docker starts too.
  set -m
  docker compose "${build[@]}" build "${services[@]}" </dev/null >"$build_log" 2>&1 &
  pid=$!
  BUILD_PID=$pid
  set +m
  build_stalled=0
  while kill -0 "$pid" 2>/dev/null; do
    # The sleep outlives a killed deploy, so it must not hold the release lock.
    sleep "$BUILD_STALL_POLL" 9>&-
    # A build that ended during the poll did not stall, however quiet it was.
    kill -0 "$pid" 2>/dev/null || break
    now=$(date +%s)
    last_output=$(stat -c %Y "$build_log" 2>/dev/null || echo "$now")
    if (( now - last_output >= BUILD_STALL_TIMEOUT )); then
      echo "==> No build output for ${BUILD_STALL_TIMEOUT}s; killing the stalled build" >&2
      stop_build
      wait "$pid" 2>/dev/null || true
      build_stalled=1
      return 1
    fi
  done
  wait "$pid" || rc=$?
  BUILD_PID=""
  # Keep the build output in the deploy log; the mtime watch needs it on disk.
  cat "$build_log"
  return "$rc"
}
build_rc=0
run_build_under_watchdog || build_rc=$?
if (( build_stalled )); then
  echo "==> Retrying the build once after the stall"
  build_rc=0
  run_build_under_watchdog || build_rc=$?
fi
if (( build_stalled )); then
  export MULTICA_BUILD_FAILURE_REASON=build_stalled
  echo "==> Build stalled without output twice; failing the deploy" >&2
  exit 1
elif (( build_rc != 0 )); then
  exit "$build_rc"
fi
if [[ -n ${VERTEX_NGINX_SITE:-} ]]; then
  # No exec: the EXIT trap must run so a failed cutover reports finish=failed.
  # The switch goes on when only this script is signalled, so hold the signal
  # until it has ended and report its result. Not ignored: the switch would
  # inherit that and could no longer roll back when it is signalled itself.
  trap : HUP INT TERM
  bash scripts/vertex-harness-switch.sh "${services[@]}"
  report_finish succeeded
  exit 0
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
