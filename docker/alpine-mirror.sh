#!/bin/sh
set -eu

# Alpine 3.25 changed both the host and the prefix. Leave custom repositories
# and the image's own defaults alone when no mirror was requested.
case "${ALPINE_MIRROR:-}" in
  ""|https://dl-cdn.alpinelinux.org) exit 0 ;;
esac

file=${1:-/etc/apk/repositories}
awk -v mirror="${ALPINE_MIRROR%/}" '
  match($0, /^https?:\/\/(dl-cdn\.alpinelinux\.org\/alpine|cdn\.alpinelinux\.org)\//) {
    print mirror "/alpine/" substr($0, RLENGTH + 1)
    next
  }
  { print }
' "$file" > "$file.tmp"
mv "$file.tmp" "$file"
