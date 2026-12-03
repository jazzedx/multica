#!/bin/sh
# Run from any directory in the integrated Multica checkout.
# POISSON_TEST_DATABASE_URL: disposable PostgreSQL DSN with CREATEDB privilege.
# POISSON_TEST_HELPER_DIR: absolute personal-connections path in the harness checkout.
# POISSON_TEST_PYTHON: optional Python executable with the pinned helper dependencies installed.
set -eu
: "${POISSON_TEST_DATABASE_URL:?set the DSN of your disposable PostgreSQL instance}"
: "${POISSON_TEST_HELPER_DIR:?set the absolute path to personal-connections}"
cd "$(dirname "$0")/.."
# The upstream package TestMain may exit zero before running any test when its
# own shared DB is unavailable. Select its buildable production files explicitly.
files=$(go list -f '{{join .GoFiles " "}}' .)
# go list prints filenames relative to this directory, all without spaces.
exec go test -count=1 -timeout=5m -v $files poisson_two_user_test.go
