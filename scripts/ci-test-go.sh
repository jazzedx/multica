#!/usr/bin/env bash
# Run in a fresh Linux CI job, from the checkout root.
set -euo pipefail

case "${1:-}" in
  regular|handler|migrate|agent) suite=$1 ;;
  *) echo "usage: $0 regular|handler|migrate|agent" >&2; exit 2 ;;
esac

# Do not inherit group/world write access on shared runners.
umask go-w
unset IS_SANDBOX
if (( EUID != 0 )); then
  exec bash scripts/test-go.sh --race --only "$suite"
fi

# This assertion deliberately needs root. Run it before dropping privileges
# so the ordinary suite cannot silently skip our only root refusal check.
if [[ $suite == agent ]]; then
  (
    cd server
    ../scripts/go-test-with-agent-cli-guard.sh -- go test -v -race -count=1 -run '^TestClaudeRootSudoPreflight$' ./pkg/agent
  )
fi

# Only hand over this job's Go caches. Keep the checkout and runner home
# untouched, and fail closed if the job has not configured isolated caches.
: "${RUNNER_TEMP:?}"
if [[ $GOCACHE != "$RUNNER_TEMP/go-build" || $GOMODCACHE != "$RUNNER_TEMP/go-mod" ||
      -L $GOCACHE || -L $GOMODCACHE ]]; then
  echo "Expected job-local Go caches under RUNNER_TEMP" >&2
  exit 1
fi
home=$(mktemp -d "$RUNNER_TEMP/go-home.XXXXXXXX")
trap 'rm -rf "$home"' EXIT
group=$(id -g nobody)
mkdir -p "$GOCACHE" "$GOMODCACHE"
chmod 700 "$GOCACHE" "$GOMODCACHE"
chown -Rh "nobody:$group" "$home" "$GOCACHE" "$GOMODCACHE"
echo "Running $suite Go tests as an unprivileged user"
HOME="$home" USER=nobody LOGNAME=nobody \
  setpriv --reuid=nobody --regid="$group" --clear-groups --no-new-privs \
  bash scripts/test-go.sh --race --only "$suite"
