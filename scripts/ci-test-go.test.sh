#!/usr/bin/env bash
set -euo pipefail

# Exercise the CI entry point with a fake suite, including the actual UID
# change on a root runner. Never launch an installed agent.
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
chmod 755 "$tmp"
cd "$tmp"
mkdir scripts server
cp "$root/scripts/ci-test-go.sh" scripts/
export RUNNER_TEMP="$tmp" GOCACHE="$tmp/go-build" GOMODCACHE="$tmp/go-mod"
mkdir -p "$GOCACHE" "$GOMODCACHE"
cat > scripts/go-test-with-agent-cli-guard.sh <<'GUARD'
#!/usr/bin/env bash
set -eu
[[ $EUID == 0 && "$*" == '-- go test -v -race -count=1 -run ^TestClaudeRootSudoPreflight$ ./pkg/agent' ]]
touch ../preflight
GUARD
chmod +x scripts/go-test-with-agent-cli-guard.sh
cat > scripts/test-go.sh <<'SUITE'
#!/usr/bin/env bash
set -eu
(( ( $(umask) & 0022 ) == 0022 ))
[[ $EUID != 0 && -w "$HOME" && -w "$GOCACHE" && -w "$GOMODCACHE" ]]
[[ -z ${IS_SANDBOX:-} && "$*" == "--race --only $EXPECTED" ]]
if [[ $EXPECTED == agent ]]; then exit 23; fi
SUITE

if (( EUID == 0 )); then
  mkdir other
  if GOCACHE="$tmp/other" EXPECTED=regular bash scripts/ci-test-go.sh regular 2>/dev/null; then
    echo "Unexpectedly accepted a cache outside the job paths" >&2
    exit 1
  fi
  [[ -O other ]]
fi
(umask 000; EXPECTED=regular bash scripts/ci-test-go.sh regular)
[[ ! -e preflight ]]
status=0
EXPECTED=agent bash scripts/ci-test-go.sh agent || status=$?
[[ $status == 23 ]]
if (( EUID == 0 )); then test -f preflight; fi
echo 'ci-test-go.test.sh: PASS'
