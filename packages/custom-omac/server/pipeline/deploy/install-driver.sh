#!/usr/bin/env bash
# Install the FlowPilot pipeline driver as a systemd oneshot service + timer.
# Safe to re-run. Never modifies .env, .pipeline/config.yaml or the remote
# state branch; only initialises the driver's local clone of pipeline/state.
set -euo pipefail

DEPLOY_DIR="${FLOWPILOT_DEPLOY_DIR:-/data/ps_harness/ps-harness-platform}"
DRIVER_DIR="${FLOWPILOT_DRIVER_DIR:-/data/ps_harness/flowpilot-driver}"
STATE_REPO="$DRIVER_DIR/state-repo"
REMOTE_STATE_REPO="$DEPLOY_DIR/.pipeline-state"
BRANCH="pipeline/state"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_DIR="/etc/systemd/system"

if [ "$(id -u)" -ne 0 ]; then
  echo "install-driver.sh must run as root (systemd units)" >&2
  exit 1
fi

for bin in node git multica; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "missing required binary: $bin" >&2
    exit 1
  fi
done

if [ ! -f "$DEPLOY_DIR/packages/custom-omac/server/pipeline/driver.ts" ]; then
  echo "driver code not found under $DEPLOY_DIR; sync the repo snapshot first" >&2
  exit 1
fi
if [ ! -d "$REMOTE_STATE_REPO" ]; then
  echo "remote state repo missing: $REMOTE_STATE_REPO" >&2
  exit 1
fi
if [ ! -f "$REMOTE_STATE_REPO/.pipeline/config.yaml" ]; then
  echo "pipeline config missing: $REMOTE_STATE_REPO/.pipeline/config.yaml" >&2
  exit 1
fi

mkdir -p "$DRIVER_DIR"
chmod 755 "$DRIVER_DIR"

if [ ! -d "$STATE_REPO/.git" ]; then
  echo "initialising driver state clone at $STATE_REPO"
  git init -b "$BRANCH" "$STATE_REPO" >/dev/null
  git -C "$STATE_REPO" remote add console "$REMOTE_STATE_REPO"
  git -C "$STATE_REPO" fetch console "refs/heads/$BRANCH:refs/remotes/console/$BRANCH"
  git -C "$STATE_REPO" update-ref "refs/heads/$BRANCH" "$(git -C "$STATE_REPO" rev-parse "refs/remotes/console/$BRANCH")"
  git -C "$STATE_REPO" reset --hard "refs/heads/$BRANCH" >/dev/null
else
  git -C "$STATE_REPO" remote set-url console "$REMOTE_STATE_REPO"
fi

install -m 0644 "$SCRIPT_DIR/flowpilot-driver.service" "$UNIT_DIR/flowpilot-driver.service"
install -m 0644 "$SCRIPT_DIR/flowpilot-driver.timer" "$UNIT_DIR/flowpilot-driver.timer"
systemctl daemon-reload
systemctl enable --now flowpilot-driver.timer
systemctl start flowpilot-driver.timer

echo "installed flowpilot-driver.timer"
echo "  status: systemctl status flowpilot-driver.timer"
echo "  manual tick: systemctl start flowpilot-driver.service"
echo "  logs: journalctl -u flowpilot-driver.service -n 100 --no-pager; tail -n 100 $DRIVER_DIR/driver.log"
