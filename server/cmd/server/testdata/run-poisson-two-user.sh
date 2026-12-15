#!/bin/sh
# Run from any directory in the integrated Multica checkout.
# POISSON_TEST_DATABASE_URL: disposable PostgreSQL DSN with CREATEDB privilege.
# POISSON_TEST_HELPER_DIR: optional override for the daemon helper source directory.
# POISSON_TEST_PYTHON: optional Python executable with the pinned helper dependencies installed.
set -eu
: "${POISSON_TEST_DATABASE_URL:?set the DSN of your disposable PostgreSQL instance}"
cd "$(dirname "$0")/.."
export POISSON_TEST_HELPER_DIR="${POISSON_TEST_HELPER_DIR:-$(realpath ../../internal/daemon/poisson)}"
# The upstream package TestMain may exit zero before running any test when its
# own shared DB is unavailable. Select its buildable production files explicitly.
files=$(go list -f '{{join .GoFiles " "}}' .)
# go list prints filenames relative to this directory, all without spaces.
exec go test -count=1 -timeout=5m -v $files poisson_two_user_test.go password_handle_test.go
