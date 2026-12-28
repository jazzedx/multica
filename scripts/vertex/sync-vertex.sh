#!/usr/bin/env bash
# Sync this repository with Vertex-Harness/multica (branch vertex-dev).
#
#   scripts/vertex/sync-vertex.sh check [--branch <branch>]
#       Fetch vertex-dev and report commits not yet in HEAD (or <branch>).
#       Read-only: changes no branch, index or working tree.
#
#   scripts/vertex/sync-vertex.sh apply [--branch <branch>] [--push]
#       Fetch vertex-dev and merge it into the current branch (or <branch>),
#       resolving conflicts in favor of vertex (-X theirs). The sync branch is
#       a "content follows vertex" mirror: anything on it that differs from
#       vertex is overwritten on purpose. Use --push to push the merge commit
#       to origin.
#
#   scripts/vertex/sync-vertex.sh watch [--branch <branch>] [--auto-push] [--interval <sec>]
#       Poll vertex-dev (default every 10 minutes) and run `apply` when a new
#       commit appears. Writes `.vertex-sync/status.json` (machine-local) so a
#       shell prompt or dashboard can read the latest check result. Stops
#       cleanly on SIGINT/SIGTERM. Use a terminal or Task Scheduler to keep it
#       running; `apply --push` pushes to origin when --auto-push is given.
#
# Remote: `vertex` when configured, else VERTEX_REMOTE_URL, else the Gitea URL.
# State:  `.vertex-sync/status.json` (last check, written by every mode).

set -euo pipefail

default_url="https://vertex-gitea.poissonsoft.com/Vertex-Harness/multica.git"
upstream_branch="vertex-dev"
status_dir=".vertex-sync"

usage() {
  sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

mode="${1:-check}"
if [ $# -gt 0 ]; then shift; fi

target_branch=""
push=0
auto_push=0
interval=600
while [ $# -gt 0 ]; do
  case "$1" in
    --branch)
      [ $# -ge 2 ] || usage
      target_branch="$2"
      shift 2
      ;;
    --push)
      push=1
      shift
      ;;
    --auto-push)
      auto_push=1
      shift
      ;;
    --interval)
      [ $# -ge 2 ] || usage
      interval="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done

case "$mode" in
  check|apply|watch) ;;
  *) usage ;;
esac

root="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "sync-vertex: not inside a git repository" >&2
  exit 2
}
cd "$root"

if git remote get-url vertex >/dev/null 2>&1; then
  remote_url="$(git remote get-url vertex)"
else
  remote_url="${VERTEX_REMOTE_URL:-$default_url}"
fi

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

write_status() {
  # $1 action, $2 branch, $3 incoming sha, $4 incoming date, $5 incoming subject,
  # $6 ahead count, $7 result
  mkdir -p "$status_dir"
  local tmp="$status_dir/.status.json.tmp"
  cat >"$tmp" <<EOF
{
  "checked_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "action": "$(json_escape "$1")",
  "branch": "$(json_escape "$2")",
  "vertex_tip": "$(json_escape "$3")",
  "vertex_date": "$(json_escape "$4")",
  "vertex_subject": "$(json_escape "$5")",
  "incoming_commits": $6,
  "result": "$(json_escape "$7")"
}
EOF
  mv "$tmp" "$status_dir/status.json"
}

fetch_tip() {
  echo "sync-vertex: fetching vertex-dev from $remote_url ..." >&2
  git fetch --no-tags "$remote_url" "$upstream_branch" >/dev/null
  incoming="$(git rev-parse FETCH_HEAD)"
}

run_check() {
  local base_ref="${target_branch:-HEAD}"
  if ! git rev-parse --verify --quiet "$base_ref" >/dev/null; then
    echo "sync-vertex: unknown branch $base_ref" >&2
    return 2
  fi
  local sha date subject count
  sha="$(git rev-parse --short "$incoming")"
  date="$(git log -1 --format='%ci' "$incoming")"
  subject="$(git log -1 --format='%s' "$incoming")"
  count="$(git rev-list --count "$base_ref..$incoming" 2>/dev/null || echo 0)"
  write_status "check" "$base_ref" "$sha" "$date" "$subject" "$count" "ok"

  echo "sync-vertex: vertex-dev tip is $sha $date $subject"
  if [ "$count" = "0" ]; then
    echo "sync-vertex: $base_ref is already up to date."
    return 0
  fi
  echo "sync-vertex: $count incoming commit(s) not in $base_ref:"
  git log --oneline "$base_ref..$incoming"
  echo "sync-vertex: changed areas:"
  git diff --name-only "$base_ref" "$incoming" | cut -d/ -f1-2 | sort | uniq -c | sort -rn | head -20
  return 0
}

run_apply() {
  local base_ref="${target_branch:-HEAD}"
  local sha date subject count branch_now
  sha="$(git rev-parse --short "$incoming")"
  date="$(git log -1 --format='%ci' "$incoming")"
  subject="$(git log -1 --format='%s' "$incoming")"
  count="$(git rev-list --count "$base_ref..$incoming" 2>/dev/null || echo 0)"
  if [ "$count" = "0" ]; then
    write_status "apply" "$base_ref" "$sha" "$date" "$subject" 0 "up-to-date"
    echo "sync-vertex: $base_ref is already up to date."
    return 0
  fi

  if [ -n "$(git status --porcelain)" ]; then
    write_status "apply" "$base_ref" "$sha" "$date" "$subject" "$count" "dirty"
    echo "sync-vertex: working tree is not clean; commit or stash first." >&2
    return 1
  fi

  branch_now="$(git branch --show-current)"
  if [ -n "$target_branch" ] && [ "$target_branch" != "$branch_now" ]; then
    git checkout "$target_branch"
    branch_now="$target_branch"
  fi

  echo "sync-vertex: merging $count commit(s) into $branch_now (conflicts -> vertex) ..."
  git merge --no-edit -X theirs \
    -m "PHP-11 chore: 以 vertex-dev $sha 内容更新本仓库" \
    "$incoming"
  echo "sync-vertex: merged; $(git log -1 --oneline)"

  if [ "$push" = "1" ]; then
    echo "sync-vertex: pushing $branch_now to origin ..."
    git push origin "$branch_now"
  fi
  write_status "apply" "$branch_now" "$sha" "$date" "$subject" 0 "merged"
  return 0
}

if [ "$mode" = "watch" ]; then
  trap 'echo "sync-vertex: stopped."; exit 0' INT TERM
  echo "sync-vertex: watching vertex-dev every ${interval}s (Ctrl+C to stop)"
  while :; do
    if fetch_tip; then
      base_ref="${target_branch:-HEAD}"
      count="$(git rev-list --count "$base_ref..$incoming" 2>/dev/null || echo 0)"
      if [ "$count" != "0" ]; then
        echo "sync-vertex: $count new commit(s) on vertex-dev at $(date '+%F %T')"
        if [ "$auto_push" = "1" ]; then
          push=1
        else
          push=0
        fi
        run_apply || echo "sync-vertex: apply failed; will retry next tick" >&2
      else
        write_status "watch" "$base_ref" "$(git rev-parse --short "$incoming")" \
          "$(git log -1 --format='%ci' "$incoming")" "$(git log -1 --format='%s' "$incoming")" 0 "up-to-date"
      fi
    else
      echo "sync-vertex: fetch failed at $(date '+%F %T')" >&2
    fi
    sleep "$interval"
  done
fi

fetch_tip
echo "sync-vertex: vertex-dev tip is $(git log -1 --format='%h %ci %s' "$incoming")"

if [ "$mode" = "check" ]; then
  run_check
else
  run_apply
fi
