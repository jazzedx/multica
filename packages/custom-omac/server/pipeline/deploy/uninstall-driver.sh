#!/usr/bin/env bash
# Stop and remove the FlowPilot driver systemd units. State repo, logs and
# backoff state under /data/ps_harness/flowpilot-driver are preserved.
set -euo pipefail

UNIT_DIR="/etc/systemd/system"

if [ "$(id -u)" -ne 0 ]; then
  echo "uninstall-driver.sh must run as root" >&2
  exit 1
fi

systemctl disable --now flowpilot-driver.timer 2>/dev/null || true
systemctl stop flowpilot-driver.service 2>/dev/null || true
rm -f "$UNIT_DIR/flowpilot-driver.service" "$UNIT_DIR/flowpilot-driver.timer"
systemctl daemon-reload

echo "removed flowpilot-driver.service and flowpilot-driver.timer"
echo "preserved /data/ps_harness/flowpilot-driver (state clone, logs, backoff state)"
echo "state branch /data/ps_harness/ps-harness-platform/.pipeline-state was not modified"
