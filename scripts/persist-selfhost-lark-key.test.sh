#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
cp scripts/persist-selfhost-lark-key.sh "$fixture/"
chmod +x "$fixture/persist-selfhost-lark-key.sh"
key=$(printf '0123456789abcdef0123456789abcdef' | base64 | tr -d '\n')
other=$(printf 'fedcba9876543210fedcba9876543210' | base64 | tr -d '\n')

cat >"$fixture/.env" <<'EOF'
JWT_SECRET=fixture
MULTICA_LARK_SECRET_REQUIRED=true
MULTICA_LARK_SECRET_FILE=private/lark-secret-key
MULTICA_LARK_SECRET_KEY=
EOF

if (cd "$fixture" && ./persist-selfhost-lark-key.sh); then
  echo "accepted missing required Lark key" >&2
  exit 1
fi

sed -i "s/^MULTICA_LARK_SECRET_KEY=.*/MULTICA_LARK_SECRET_KEY=$key/" "$fixture/.env"
(cd "$fixture" && ./persist-selfhost-lark-key.sh)
test "$(cat "$fixture/private/lark-secret-key")" = "$key"
test "$(stat -c '%a' "$fixture/private/lark-secret-key")" = 600
test "$(stat -c '%a' "$fixture/.env")" = 600

sed -i 's/^MULTICA_LARK_SECRET_KEY=.*/MULTICA_LARK_SECRET_KEY=/' "$fixture/.env"
(cd "$fixture" && ./persist-selfhost-lark-key.sh)
grep -Fxq "MULTICA_LARK_SECRET_KEY=$key" "$fixture/.env"

sed -i "s/^MULTICA_LARK_SECRET_KEY=.*/MULTICA_LARK_SECRET_KEY=$other/" "$fixture/.env"
if (cd "$fixture" && ./persist-selfhost-lark-key.sh); then
  echo "accepted a changed Lark key" >&2
  exit 1
fi

echo "Lark key persistence checks passed"
