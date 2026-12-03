#!/usr/bin/env bash
# Run against a disposable PostgreSQL instance with CREATEDB privileges.
set -euo pipefail
: "${POISSON_TEST_DATABASE_URL:?Set the DSN for a disposable PostgreSQL database}"
export POISSON_TEST_HELPER_DIR
POISSON_TEST_HELPER_DIR=$(realpath "$(dirname "$0")")
root=$(realpath "$POISSON_TEST_HELPER_DIR/../..")
export DATABASE_URL="$POISSON_TEST_DATABASE_URL"
cd "$root/server"
go run ./cmd/migrate up
go test -count=1 -run 'Poisson|FromEnvSecurityPrerequisites' ./internal/poissonaccount ./internal/handler
sh "$root/server/cmd/server/testdata/run-poisson-two-user.sh"
go build -o /dev/null ./cmd/server
