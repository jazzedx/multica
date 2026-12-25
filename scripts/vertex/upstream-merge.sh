#!/usr/bin/env bash
# Upstream merge helper for this fork. Runbook: docs/upstream-merge.zh.md.
#
#   scripts/vertex/upstream-merge.sh precheck <ref>
#       Read-only trial merge of <ref> (for example upstream/main or a release
#       tag) into HEAD: conflicts classified TRIM / GENERATED / MIGRATION /
#       DOC-LOCALE / FEATURE, the trimmed paths the merge would bring back
#       without a conflict, forbidden references in the result, and upstream
#       migrations whose number is already used here. Changes no ref, the
#       index or the working tree. Fetch first (`git fetch upstream --tags`).
#
#   scripts/vertex/upstream-merge.sh post [<ref>]
#       After you ran `git merge <ref>` yourself (conflicts may still be open):
#       removes the trimmed paths from the index (which also resolves their
#       modify/delete conflicts), lists the conflicts left by class, checks
#       that directories kept identical to upstream still are, says how to
#       regenerate generated files, and runs the trim guard. It never commits.
#
# Exit codes: 0 ok, 1 something needs attention (listed), 2 usage error.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
trims="$script_dir/trims.mjs"

usage() {
  sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

[ $# -ge 1 ] || usage
mode="$1"
shift

root="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "upstream-merge: not inside a git repository" >&2
  exit 2
}
cd "$root"

case "$mode" in
  precheck)
    [ $# -eq 1 ] || usage
    ref="$1"
    if ! git rev-parse --verify --quiet "$ref^{commit}" >/dev/null; then
      echo "upstream-merge: unknown ref $ref (fetch it first)" >&2
      exit 2
    fi
    node "$trims" precheck "$ref"
    ;;

  post)
    [ $# -le 1 ] || usage
    ref="${1:-}"
    if [ -z "$ref" ] && git rev-parse --verify --quiet MERGE_HEAD >/dev/null; then
      ref="MERGE_HEAD"
    fi
    status=0

    echo "== Removing trimmed paths"
    node "$trims" prune || status=1

    echo
    echo "== Conflicts left"
    unmerged="$(git diff --name-only --diff-filter=U)"
    if [ -n "$unmerged" ]; then
      git diff --name-only -z --diff-filter=U | xargs -0 node "$trims" classify | sort
      status=1
    else
      echo "none"
    fi

    if [ -n "$ref" ]; then
      echo
      echo "== Directories that must stay identical to $ref"
      node "$trims" drift "$ref" || status=1
    fi

    echo
    echo "== Regenerate after resolving the sources"
    echo "  make sqlc                      # server/pkg/db/generated from queries/*.sql"
    echo "  pnpm install --lockfile-only   # pnpm-lock.yaml from the package.json files"
    echo "  pnpm generate:reserved-slugs   # when server/internal/handler/reserved_slugs.json changed"
    echo "  lastMergedUpstreamNumber       # in server/internal/migrations/migrations_lint_fork_test.go, when upstream added migrations"
    echo "  upstream's migrations keep their names; after committing, run the checks in the runbook."

    echo
    echo "== Trim guard"
    node "$trims" check || status=1
    exit "$status"
    ;;

  *)
    usage
    ;;
esac
