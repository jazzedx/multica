#!/usr/bin/env bash
# Run the Makefile's self-host deploy recipes against a stubbed docker and
# check what Compose would receive. Nothing is pulled, built or started.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT

fail() {
  echo "$1" >&2
  exit 1
}

mkdir -p "$fixture/repo/scripts" "$fixture/bin" "$fixture/home"
repo="$fixture/repo"
cp "$ROOT_DIR/scripts/persist-selfhost-lark-key.sh" "$ROOT_DIR/scripts/selfhost-upstream-notice.sh" "$repo/scripts/"
printf '#!/usr/bin/env bash\nexit 0\n' >"$repo/scripts/selfhost-wait.sh"

# The docker stub records its arguments and the environment Compose would use.
cat >"$fixture/bin/docker" <<EOF
#!/usr/bin/env bash
{
  printf 'args=%s\n' "\$*"
  if [ "\${MULTICA_LARK_SECRET_KEY+set}" = set ]; then
    printf 'key=%s\n' "\$MULTICA_LARK_SECRET_KEY"
  else
    echo 'key unset'
  fi
  printf 'commit=%s\n' "\${COMMIT-}"
} >>"$fixture/docker.log"
EOF
chmod +x "$fixture/bin/docker"

key=$(printf '0123456789abcdef0123456789abcdef' | base64 | tr -d '\n')
mkdir -p "$fixture/private"
printf '%s\n' "$key" >"$fixture/private/lark-secret-key"

# run_make <target>: runs one recipe in the fixture with a clean environment.
run_make() {
  : >"$fixture/docker.log"
  env -i PATH="$fixture/bin:$PATH" HOME="$fixture/home" GIT_CEILING_DIRECTORIES="$fixture" \
    make --no-print-directory -C "$repo" -f "$ROOT_DIR/Makefile" "$1" ENV_FILE=.env \
    >"$fixture/make.out" 2>&1 || fail "make $1 failed: $(cat "$fixture/make.out")"
}

# A regenerated .env lost the Lark key that a separate file still holds. Make
# includes the empty value before the recipe restores it, and Compose must
# not receive that stale empty value: it would win over the restored .env.
for target in selfhost-start selfhost-build-start; do
  printf '%s\n' 'JWT_SECRET=fixture' "MULTICA_LARK_SECRET_FILE=$fixture/private/lark-secret-key" \
    'MULTICA_LARK_SECRET_KEY=' >"$repo/.env"
  run_make "$target"
  grep -Fxq "MULTICA_LARK_SECRET_KEY=$key" "$repo/.env" || fail "$target: .env did not get the key back"
  grep -q '^args=compose ' "$fixture/docker.log" || fail "$target: Compose never ran"
  if grep -q '^key=' "$fixture/docker.log"; then
    fail "$target: Compose received MULTICA_LARK_SECRET_KEY from Make: $(cat "$fixture/docker.log")"
  fi
done

# Outside a git repository the build is stamped "unknown", which machines
# never follow, and git's complaints stay out of the build output.
run_make selfhost-build-start
[[ $(sed -n 's/^commit=//p' "$fixture/docker.log") == unknown ]] ||
  fail "build without git: unexpected $(grep '^commit=' "$fixture/docker.log")"
if grep -qi '^usage: git' "$fixture/make.out"; then
  fail "build without git: git printed to the build output: $(cat "$fixture/make.out")"
fi

# `make selfhost` warns that it installs the upstream images, unless .env
# points both images somewhere else; the build path never warns.
printf '%s\n' 'JWT_SECRET=fixture' >"$repo/.env"
run_make selfhost-start
grep -q 'make selfhost-build' "$fixture/make.out" || fail "selfhost-start: no notice about the upstream images"
run_make selfhost-build-start
if grep -q 'upstream' "$fixture/make.out"; then fail "selfhost-build-start: warned about upstream images"; fi
printf '%s\n' 'MULTICA_BACKEND_IMAGE=registry.example.com/backend' \
  'MULTICA_WEB_IMAGE=registry.example.com/web' >>"$repo/.env"
run_make selfhost-start
if grep -q 'upstream' "$fixture/make.out"; then fail "selfhost-start: warned about custom images"; fi

# The build is stamped with the full commit, plus a hash of the changes when
# the tree is dirty, so machines that follow the server's CLI by commit pick
# up every rebuild.
git_fixture() {
  git -C "$repo" -c user.name=fixture -c user.email=fixture@example.com "$@"
}
git_fixture init -q
echo one >"$repo/tracked.txt"
git_fixture add tracked.txt
git_fixture commit -q -m fixture
head=$(git_fixture rev-parse HEAD)

build_commit() {
  run_make selfhost-build-start
  sed -n 's/^commit=//p' "$fixture/docker.log"
}
[[ $(build_commit) == "$head" ]] || fail "clean build: expected COMMIT=$head, got $(build_commit)"
echo two >"$repo/tracked.txt"
first=$(build_commit)
[[ $first =~ ^$head-dirty\.[0-9a-f]{8}$ ]] || fail "dirty build: unexpected COMMIT=$first"
echo three >"$repo/tracked.txt"
second=$(build_commit)
[[ $second =~ ^$head-dirty\.[0-9a-f]{8}$ && $second != "$first" ]] ||
  fail "a different dirty build reused COMMIT=$first (got $second)"

echo "Self-host make recipe checks passed"
