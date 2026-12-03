#!/bin/sh
# Run from any directory after applying the native settings and dispatcher patches.
# POISSON_TEST_DATABASE_URL: disposable PostgreSQL DSN with CREATEDB privilege.
# POISSON_BROKER_DIR: absolute personal-connections path in the harness checkout.
# POISSON_TEST_PYTHON: optional Python executable with the broker's Flask installed.
set -eu
: "${POISSON_TEST_DATABASE_URL:?set the DSN of your disposable PostgreSQL instance}"
: "${POISSON_BROKER_DIR:?set the absolute path to personal-connections}"
cd "$(dirname "$0")/.."
# The upstream package TestMain may exit zero before running any test when its
# own shared DB is unavailable. Select its buildable production files explicitly.
files=$(go list -f '{{join .GoFiles " "}}' .)
# go list prints filenames relative to this directory, all without spaces.
exec go test -count=1 -timeout=5m -v $files poisson_two_user_test.go
