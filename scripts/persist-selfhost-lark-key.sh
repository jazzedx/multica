#!/usr/bin/env bash
# Keep the Lark/Feishu encryption key outside a replaceable checkout config.
# A deployment must refuse to continue when a persisted key and .env disagree.
set -euo pipefail

env_file=${MULTICA_ENV_FILE:-${ENV_FILE:-.env}}
if [[ ! -f $env_file ]]; then
  exit 0
fi

read_env_value() {
  local name=$1
  sed -n "s/^${name}=//p" "$env_file" | tail -n 1 | tr -d "\"'"
}

valid_key() {
  local value=$1 decoded_bytes
  [[ $value =~ ^[A-Za-z0-9+/]+={0,2}$ ]] || return 1
  decoded_bytes=$(printf '%s' "$value" | base64 -d 2>/dev/null | wc -c) || return 1
  [[ $decoded_bytes -eq 32 ]]
}

required=${MULTICA_LARK_SECRET_REQUIRED:-$(read_env_value MULTICA_LARK_SECRET_REQUIRED)}
secret_file=${MULTICA_LARK_SECRET_FILE:-$(read_env_value MULTICA_LARK_SECRET_FILE)}
secret_file=${secret_file:-${MULTICA_PRIVATE_CONFIG_DIR:-/data/workspace/multica-private-config}/lark-secret-key}

env_key=${MULTICA_LARK_SECRET_KEY:-$(read_env_value MULTICA_LARK_SECRET_KEY)}
persisted_key=
if [[ -e $secret_file ]]; then
  [[ -f $secret_file && ! -L $secret_file ]] || {
    echo "Lark secret file must be a regular file: $secret_file" >&2
    exit 1
  }
  persisted_key=$(tr -d '\r\n' <"$secret_file")
  valid_key "$persisted_key" || {
    echo "Lark secret file is invalid: $secret_file" >&2
    exit 1
  }
fi

if [[ -n $env_key ]]; then
  valid_key "$env_key" || {
    echo "MULTICA_LARK_SECRET_KEY is invalid" >&2
    exit 1
  }
fi

if [[ -n $env_key && -n $persisted_key && $env_key != "$persisted_key" ]]; then
  echo "MULTICA_LARK_SECRET_KEY differs from the persisted Lark key; refusing deployment" >&2
  exit 1
fi

key=${persisted_key:-$env_key}
if [[ -z $key ]]; then
  if [[ ${required,,} == true || ${required,,} == 1 || ${required,,} == yes ]]; then
    echo "A persisted Lark key is required but was not found: $secret_file" >&2
    exit 1
  fi
  exit 0
fi

umask 077
mkdir -p "$(dirname "$secret_file")"
chmod 700 "$(dirname "$secret_file")"
if [[ -z $persisted_key ]]; then
  tmp=$(mktemp "${secret_file}.XXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  printf '%s\n' "$key" >"$tmp"
  chmod 600 "$tmp"
  mv -f -- "$tmp" "$secret_file"
  trap - EXIT
fi

# Keep direct `docker compose` and future deploys safe even if the checkout
# .env is regenerated. The separate file remains the source of truth.
tmp_env=$(mktemp "${env_file}.XXXXXX")
trap 'rm -f -- "$tmp_env"' EXIT
awk -v key="$key" '
  BEGIN { replaced = 0 }
  /^MULTICA_LARK_SECRET_KEY=/ { print "MULTICA_LARK_SECRET_KEY=" key; replaced = 1; next }
  { print }
  END { if (!replaced) print "MULTICA_LARK_SECRET_KEY=" key }
' "$env_file" >"$tmp_env"
chmod 600 "$tmp_env"
mv -f -- "$tmp_env" "$env_file"
trap - EXIT

export MULTICA_LARK_SECRET_KEY="$key"
