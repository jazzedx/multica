#!/usr/bin/env bash
# Install a git reference-transaction hook that auto-publishes local
# pipeline/state updates (including evidence committed with git plumbing) to
# the console state repository.
#
# Usage: install-local-state-sync.sh [--remote <url>] [--hooks-dir <dir>] [--repo <dir>]
#   --remote     Configure the repository's `console` remote (git remote add/set-url)
#   --hooks-dir  Override hooks directory (default: common git dir /hooks)
#   --repo       Repository/worktree root (default: current git top level)
set -euo pipefail

REPO_DIR="${PIPELINE_REPO_DIR:-$(git rev-parse --show-toplevel)}"
REMOTE_URL=""
HOOKS_DIR=""

while [ $# -gt 0 ]; do
  case "$1" in
    --remote)
      [ $# -ge 2 ] || { echo "--remote requires a value" >&2; exit 2; }
      REMOTE_URL="$2"
      shift 2
      ;;
    --hooks-dir)
      [ $# -ge 2 ] || { echo "--hooks-dir requires a value" >&2; exit 2; }
      HOOKS_DIR="$2"
      shift 2
      ;;
    --repo)
      [ $# -ge 2 ] || { echo "--repo requires a value" >&2; exit 2; }
      REPO_DIR="$2"
      shift 2
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

COMMON_DIR="$(git -C "$REPO_DIR" rev-parse --path-format=absolute --git-common-dir)"
if [ -z "$HOOKS_DIR" ]; then
  HOOKS_DIR="$COMMON_DIR/hooks"
fi
mkdir -p "$HOOKS_DIR"

if [ -n "$REMOTE_URL" ]; then
  if git -C "$REPO_DIR" remote get-url console >/dev/null 2>&1; then
    git -C "$REPO_DIR" remote set-url console "$REMOTE_URL"
  else
    git -C "$REPO_DIR" remote add console "$REMOTE_URL"
  fi
  echo "configured git remote console -> $REMOTE_URL"
fi

if ! git -C "$REPO_DIR" remote get-url console >/dev/null 2>&1 && [ -z "${PIPELINE_CONSOLE_STATE_REMOTE:-}" ]; then
  echo "warning: no console state remote configured; set git remote console or PIPELINE_CONSOLE_STATE_REMOTE" >&2
fi

SCRIPT_PATH="$REPO_DIR/packages/custom-omac/server/pipeline/state-publish-cli.ts"
if [ ! -f "$SCRIPT_PATH" ]; then
  echo "publisher script not found: $SCRIPT_PATH" >&2
  exit 1
fi

HOOK="$HOOKS_DIR/reference-transaction"
LOG_PATH="$COMMON_DIR/pipeline-state-sync.log"

cat > "$HOOK" <<EOF
#!/bin/sh
# Auto-publish pipeline/state updates to the console state repository.
# Installed by packages/custom-omac/server/pipeline/deploy/install-local-state-sync.sh
[ "\$1" = "committed" ] || exit 0
[ -n "\$PIPELINE_STATE_SYNC_ACTIVE" ] && exit 0
STATE_BRANCH="\${PIPELINE_CONSOLE_STATE_BRANCH:-pipeline/state}"
hit=0
while read -r old new ref; do
  if [ "\$ref" = "refs/heads/\$STATE_BRANCH" ] && [ "\$old" != "\$new" ]; then
    hit=1
  fi
done
[ "\$hit" = "1" ] || exit 0
REPO_ROOT="$REPO_DIR"
SCRIPT="$SCRIPT_PATH"
LOG="$LOG_PATH"
if [ ! -f "\$SCRIPT" ]; then exit 0; fi
cd "\$REPO_ROOT" || exit 0
if command -v node >/dev/null 2>&1; then
  node --no-warnings --experimental-strip-types "\$SCRIPT" "\$REPO_ROOT" "\$STATE_BRANCH" >> "\$LOG" 2>&1 || true
fi
exit 0
EOF
chmod +x "$HOOK"

echo "installed reference-transaction hook at $HOOK"
echo "  publisher: $SCRIPT_PATH"
echo "  sync log:  $LOG_PATH"
echo "  manual:    pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts state-sync"
