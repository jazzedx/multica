#!/usr/bin/env bash
set -euo pipefail
script=$(realpath "$(dirname "$0")/repository-upstream.sh")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
git init -q
git config user.email fixture@example.com
git config user.name Test
git commit -q --allow-empty -m "upstream"
git tag release
git commit -q --allow-empty -m "team"
args=(00000000-0000-4000-8000-000000000000 0123456789abcdef0123456789abcdef)
bash "$script" "${args[@]}" release >out
grep -qx "$(git rev-parse release)" out
if grep -qx "$(git rev-parse HEAD)" out; then exit 1; fi
if bash "$script" "${args[@]}" HEAD 2>/dev/null; then exit 1; fi
if bash "$script" "${args[0]}" "bad-input" release; then exit 1; fi
echo "Upstream revision checks passed"
