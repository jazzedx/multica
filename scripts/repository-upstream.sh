#!/usr/bin/env bash
# Emit a psql transaction from a verified upstream revision in a full clone.
# Usage: repository-upstream.sh WORKSPACE_UUID REPOSITORY_ID UPSTREAM_REV [BRANCH] | psql ...
set -euo pipefail
[[ $# -eq 3 || $# -eq 4 ]] || { echo 'Expected workspace UUID, repository ID, upstream revision and optional branch' >&2; exit 2; }
[[ $1 =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ && $2 =~ ^[a-f0-9]{32}$ ]] || exit 2
[[ $(git rev-parse --is-shallow-repository) == false ]] || { echo 'A full clone is required' >&2; exit 1; }
upstream=$(git rev-parse --verify --end-of-options "$3^{commit}")
target=$(git rev-parse --verify --end-of-options "${4:-HEAD}^{commit}")
[[ $upstream != "$target" ]] && git merge-base --is-ancestor "$upstream" "$target" || {
  echo 'Upstream must be an ancestor of the selected branch' >&2
  exit 1
}
cat <<SQL
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE upstream_revisions (sha text PRIMARY KEY CHECK (sha ~ '^[a-f0-9]{40,64}$')) ON COMMIT DROP;
COPY upstream_revisions FROM STDIN;
SQL
git rev-list "$upstream"
cat <<SQL
\.
INSERT INTO repository_upstream (workspace_id, repository_id, commit_shas)
SELECT id, '$2', ARRAY(SELECT sha FROM upstream_revisions ORDER BY sha)
FROM workspace WHERE id='$1' FOR KEY SHARE
ON CONFLICT (workspace_id,repository_id) DO UPDATE SET commit_shas=EXCLUDED.commit_shas;
COMMIT;
SQL
