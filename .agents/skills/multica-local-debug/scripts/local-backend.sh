#!/usr/bin/env bash
# Local Go backend for full-stack debugging, without `make` (Windows has Git
# Bash but no make). Equivalent to `make setup && make api-dev` for the main
# checkout: shared compose postgres -> .env + scripts/local-env.sh -> migrate
# -> `go run ./cmd/server` on $PORT (8080 by default).
#
#   bash .agents/skills/multica-local-debug/scripts/local-backend.sh            # migrate + serve
#   bash .agents/skills/multica-local-debug/scripts/local-backend.sh --no-migrate
#
# Point the frontend at it by leaving REMOTE_API_URL commented in .env and
# restarting `next dev` (dev rewrites fall back to localhost:8080).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$ROOT"

if ! command -v go >/dev/null 2>&1; then
  if [ -x "/c/Program Files/Go/bin/go" ]; then export PATH="/c/Program Files/Go/bin:$PATH"
  else echo "go toolchain not found on PATH" >&2; exit 1; fi
fi

if ! docker info >/dev/null 2>&1; then
  echo "Docker daemon is not running; start Docker Desktop first." >&2
  exit 1
fi
docker compose up -d postgres >/dev/null
bash scripts/ensure-postgres.sh .env

set -a
# shellcheck disable=SC1091
. ./.env
# shellcheck disable=SC1091
. ./scripts/local-env.sh
set +a

export DATABASE_URL="${DATABASE_URL:-postgres://${POSTGRES_USER:-multica}:${POSTGRES_PASSWORD:-multica}@localhost:${POSTGRES_PORT:-5432}/${POSTGRES_DB:-multica}?sslmode=disable}"
if [ -z "${JWT_SECRET:-}" ]; then
  export JWT_SECRET="local-dev-only-$(date +%s)-0123456789abcdef0123456789"
  echo "JWT_SECRET unset; using an ephemeral one for this run (sessions reset on restart)."
fi

if [[ "${1:-}" != "--no-migrate" ]]; then
  (cd server && go run ./cmd/migrate up)
fi
echo "api listening on http://localhost:${PORT:-8080}  (APP_ENV=${APP_ENV:-development}, dev code=${MULTICA_DEV_VERIFICATION_CODE:-<unset>})"
cd server
exec go run ./cmd/server
