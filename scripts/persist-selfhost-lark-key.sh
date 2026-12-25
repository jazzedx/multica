#!/usr/bin/env bash
# Keep the Lark/Feishu encryption key outside a replaceable checkout config.
# A deployment must refuse to continue when a persisted key and .env disagree.
#
# Must run on bash 3.2 (macOS) as well as current GNU bash.
#
# Exit codes, so callers and tests can tell the refusals apart:
#   0  nothing to do, or the key is persisted and present in .env
#   2  a configured key or the persisted key file is invalid
#   3  a persisted key is required but none was found
#   4  .env holds a different key than the persisted one
#   5  the directory for the persisted key cannot be written
#   6  .env could not be rewritten; the full intended content is left in a
#      .env.XXXXXX file next to it
set -euo pipefail

env_file=${MULTICA_ENV_FILE:-${ENV_FILE:-.env}}
if [[ ! -f $env_file ]]; then
  exit 0
fi

# normalize trims surrounding whitespace and one matching pair of quotes, the
# way Compose reads a .env value. `make` keeps the quotes when it includes .env
# and exports the value, so environment values need the same treatment.
normalize() {
  local value=$1
  value=${value#"${value%%[![:space:]]*}"}
  value=${value%"${value##*[![:space:]]}"}
  if [[ ${#value} -ge 2 ]]; then
    case $value in
      \"*\" | \'*\') value=${value:1:${#value}-2} ;;
    esac
  fi
  printf '%s' "$value"
}

read_env_value() {
  local name=$1
  normalize "$(sed -n "s/^${name}=//p" "$env_file" | tail -n 1)"
}

valid_key() {
  local value=$1 decoded_bytes
  [[ $value =~ ^[A-Za-z0-9+/]+={0,2}$ ]] || return 1
  decoded_bytes=$(printf '%s' "$value" | base64 -d 2>/dev/null | wc -c) || return 1
  [[ $decoded_bytes -eq 32 ]]
}

# A managed host keeps its private config under /data; elsewhere the key goes
# to the user's config directory.
default_private_dir() {
  local managed=/data/workspace/multica-private-config
  if [[ -d $managed ]]; then
    printf '%s' "$managed"
  else
    printf '%s' "${XDG_CONFIG_HOME:-${HOME:-.}/.config}/multica"
  fi
}

required=$(normalize "${MULTICA_LARK_SECRET_REQUIRED:-$(read_env_value MULTICA_LARK_SECRET_REQUIRED)}")
secret_file=$(normalize "${MULTICA_LARK_SECRET_FILE:-$(read_env_value MULTICA_LARK_SECRET_FILE)}")
env_key=$(normalize "${MULTICA_LARK_SECRET_KEY:-$(read_env_value MULTICA_LARK_SECRET_KEY)}")

if [[ -z $secret_file ]]; then
  private_dir=$(normalize "${MULTICA_PRIVATE_CONFIG_DIR:-}")
  secret_file=${private_dir:-$(default_private_dir)}/lark-secret-key
fi

persisted_key=
if [[ -e $secret_file ]]; then
  [[ -f $secret_file && ! -L $secret_file ]] || {
    echo "Lark secret file must be a regular file: $secret_file" >&2
    exit 2
  }
  persisted_key=$(tr -d '\r\n' <"$secret_file")
  valid_key "$persisted_key" || {
    echo "Lark secret file is invalid: $secret_file" >&2
    exit 2
  }
fi

if [[ -n $env_key ]]; then
  valid_key "$env_key" || {
    echo "MULTICA_LARK_SECRET_KEY is invalid" >&2
    exit 2
  }
fi

if [[ -n $env_key && -n $persisted_key && $env_key != "$persisted_key" ]]; then
  echo "MULTICA_LARK_SECRET_KEY differs from the persisted Lark key in $secret_file; refusing deployment." >&2
  echo "After rotating the key (rekey_secrets with MULTICA_LARK_SECRET_KEY_PREVIOUS), write the new key into $secret_file as well." >&2
  exit 4
fi

key=${persisted_key:-$env_key}
if [[ -z $key ]]; then
  case $(printf '%s' "$required" | tr '[:upper:]' '[:lower:]') in
    true | 1 | yes)
      echo "A persisted Lark key is required but was not found: $secret_file" >&2
      exit 3
      ;;
  esac
  exit 0
fi

umask 077
if [[ -z $persisted_key ]]; then
  secret_dir=$(dirname "$secret_file")
  if ! mkdir -p "$secret_dir" 2>/dev/null || [[ ! -w $secret_dir ]]; then
    echo "Cannot write the Lark key to $secret_dir." >&2
    echo "Set MULTICA_LARK_SECRET_FILE to a writable file path, or MULTICA_PRIVATE_CONFIG_DIR to a writable directory." >&2
    exit 5
  fi
  tmp=$(mktemp "${secret_file}.XXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  printf '%s\n' "$key" >"$tmp"
  chmod 600 "$tmp"
  mv -f -- "$tmp" "$secret_file"
  trap - EXIT
fi

# Keep direct `docker compose` and future deploys safe even if the checkout
# .env is regenerated. The separate file remains the source of truth.
if [[ $(read_env_value MULTICA_LARK_SECRET_KEY) == "$key" ]]; then
  exit 0
fi
tmp_env=$(mktemp "${env_file}.XXXXXX")
trap 'rm -f -- "$tmp_env"' EXIT
awk -v key="$key" '
  BEGIN { replaced = 0 }
  /^MULTICA_LARK_SECRET_KEY=/ { print "MULTICA_LARK_SECRET_KEY=" key; replaced = 1; next }
  { print }
  END { if (!replaced) print "MULTICA_LARK_SECRET_KEY=" key }
' "$env_file" >"$tmp_env"
# Write into the existing file rather than renaming over it: a symlinked .env
# keeps pointing at its target, and the file keeps its owner and mode. The
# write truncates .env first, so a failed write must keep the temp file: it is
# then the only complete copy.
trap - EXIT
if ! cat -- "$tmp_env" >"$env_file"; then
  echo "Could not rewrite $env_file; its intended content is in $tmp_env" >&2
  exit 6
fi
rm -f -- "$tmp_env"
