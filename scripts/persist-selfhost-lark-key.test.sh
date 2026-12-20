#!/usr/bin/env bash
# Exercise scripts/persist-selfhost-lark-key.sh on BSD (macOS) and GNU userland.
# The script runs under /bin/bash when it exists, so a macOS run catches
# syntax that bash 3.2 does not support.
set -euo pipefail
cd "$(dirname "$0")/.."

fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
cp scripts/persist-selfhost-lark-key.sh "$fixture/"
shell=bash
[[ -x /bin/bash ]] && shell=/bin/bash
key=$(printf '0123456789abcdef0123456789abcdef' | base64 | tr -d '\n')
other=$(printf 'fedcba9876543210fedcba9876543210' | base64 | tr -d '\n')

# The caller's own configuration must not leak into the fixture runs.
unset MULTICA_LARK_SECRET_KEY MULTICA_LARK_SECRET_FILE MULTICA_LARK_SECRET_REQUIRED \
  MULTICA_PRIVATE_CONFIG_DIR MULTICA_ENV_FILE ENV_FILE

fail() {
  echo "$1" >&2
  exit 1
}

# run <expected exit code> [VAR=value ...]: runs the script in the fixture and
# fails unless it exits with exactly that code.
run() {
  local want=$1 rc=0
  shift
  (cd "$fixture" && env "$@" "$shell" ./persist-selfhost-lark-key.sh) 2>"$fixture/stderr" || rc=$?
  [[ $rc == "$want" ]] || fail "expected exit $want, got $rc: $(cat "$fixture/stderr")"
}

set_env_key() {
  awk -v line="MULTICA_LARK_SECRET_KEY=$1" '
    /^MULTICA_LARK_SECRET_KEY=/ { print line; next } { print }
  ' "$fixture/real.env" >"$fixture/real.env.new"
  cat "$fixture/real.env.new" >"$fixture/real.env"
  rm -f "$fixture/real.env.new"
}

# GNU stat first: GNU `stat -f` reports on the file system and succeeds.
mode_of() {
  stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"
}

mtime_of() {
  stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"
}

secret="$fixture/private/lark-secret-key"

# No key anywhere and none required: nothing is created and the run succeeds,
# even when the key directory could not be written.
printf 'JWT_SECRET=fixture\nMULTICA_LARK_SECRET_KEY=\n' >"$fixture/real.env"
ln -s real.env "$fixture/.env"
run 0 MULTICA_PRIVATE_CONFIG_DIR="$fixture/missing"
[[ ! -e $fixture/missing ]] || fail "created a key directory without a key"

cat >"$fixture/real.env" <<'EOF'
JWT_SECRET=fixture
MULTICA_LARK_SECRET_REQUIRED=True
MULTICA_LARK_SECRET_FILE=private/lark-secret-key
MULTICA_LARK_SECRET_KEY=
EOF
chmod 640 "$fixture/real.env"

# A required key that exists nowhere is refused.
run 3
[[ ! -e $secret ]] || fail "wrote a key file for a missing key"

# A key in .env is persisted; .env stays a symlink and keeps its mode.
set_env_key "$key"
run 0
[[ $(cat "$secret") == "$key" ]] || fail "persisted file does not hold the key"
[[ $(mode_of "$secret") == 600 ]] || fail "persisted key file is not 0600"
[[ -L $fixture/.env ]] || fail "replaced the symlinked .env"
[[ $(mode_of "$fixture/real.env") == 640 ]] || fail "changed the mode of .env"

# A .env that already holds the key, quoted, is left untouched.
set_env_key "\"$key\""
touch -t 200001010000 "$fixture/real.env"
before=$(mtime_of "$fixture/real.env")
run 0
[[ $(mtime_of "$fixture/real.env") == "$before" ]] || fail "rewrote a .env that already held the key"

# `make` exports a quoted .env value with its quotes; it is still accepted.
run 0 MULTICA_LARK_SECRET_KEY="\"$key\""
run 0 MULTICA_LARK_SECRET_KEY="'$key'"

# A regenerated .env gets the persisted key back, through the symlink.
set_env_key ""
run 0
grep -Fxq "MULTICA_LARK_SECRET_KEY=$key" "$fixture/real.env" || fail ".env did not get the key back"
[[ -L $fixture/.env ]] || fail "replaced the symlinked .env"

# A different key is refused and nothing changes.
set_env_key "$other"
cp "$fixture/real.env" "$fixture/before.env"
run 4
cmp -s "$fixture/real.env" "$fixture/before.env" || fail "changed .env on a refused run"
[[ $(cat "$secret") == "$key" ]] || fail "changed the persisted key on a refused run"

# A .env whose rewrite fails keeps the full intended content in its temp file
# instead of deleting the only complete copy. Root ignores the read-only mode,
# so the case only runs as a regular user.
if [[ $(id -u) != 0 ]]; then
  printf '%s\n' 'JWT_SECRET=fixture' 'MULTICA_LARK_SECRET_FILE=private/lark-secret-key' \
    'MULTICA_LARK_SECRET_KEY=' >"$fixture/readonly.env"
  chmod 444 "$fixture/readonly.env"
  ln -sf readonly.env "$fixture/.env"
  run 6
  leftover=$(find "$fixture" -maxdepth 1 -name '.env.?*' -type f)
  [[ -n $leftover && $(printf '%s\n' "$leftover" | wc -l) -eq 1 ]] ||
    fail "expected one temp file left after the failed rewrite, got: $leftover"
  grep -Fxq 'JWT_SECRET=fixture' "$leftover" || fail "the temp file lost the other settings"
  grep -Fxq "MULTICA_LARK_SECRET_KEY=$key" "$leftover" || fail "the temp file lacks the key"
  rm -f -- "$leftover"
  ln -sf real.env "$fixture/.env"
fi

# Invalid keys are refused.
run 2 MULTICA_LARK_SECRET_KEY=not-a-key

# A key directory that cannot be created is reported, not a bare mkdir error.
rm -f "$fixture/.env"
printf 'MULTICA_LARK_SECRET_KEY=%s\n' "$key" >"$fixture/.env"
: >"$fixture/blocker"
run 5 MULTICA_PRIVATE_CONFIG_DIR="$fixture/blocker/sub"

# Without any setting the key goes to the user's config directory. Skipped on
# a host with the managed private config directory, which must not be touched.
if [[ ! -d /data/workspace/multica-private-config ]]; then
  run 0 XDG_CONFIG_HOME="$fixture/xdg"
  [[ $(cat "$fixture/xdg/multica/lark-secret-key") == "$key" ]] ||
    fail "default key file is not under XDG_CONFIG_HOME"
fi

echo "Lark key persistence checks passed"
