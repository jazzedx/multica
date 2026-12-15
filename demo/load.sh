#!/usr/bin/env bash
# Load the boards demo snapshot (demo/boards-demo.sql) into a Multica database.
#
# The snapshot holds two synthetic workspaces (boards-qa, boards-gallery) with
# four synthetic members. Every date and timestamp is shifted so the snapshot's
# anchor day becomes the day of loading, which keeps time-windowed boards
# populated. The load runs in one transaction and refuses to run twice.
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
usage: demo/load.sh [options]

Target (pick one; default is --container multica-postgres-1):
  --container NAME     run psql inside this Postgres container (uses its
                       POSTGRES_USER / POSTGRES_DB)
  --database NAME      with --container, use this database instead
  --url DATABASE_URL   run the local psql against this connection string

Options:
  --email-domain D     rename the demo members to multica-demo-<name>@D, for
                       instances whose access allowlist rejects example.test
  --member EMAIL       also add this existing account to both demo workspaces
                       as an admin, so a presenter can use their own login
  --enroll CONTAINER   after loading, issue a one-time initial password for
                       each demo member with password-enroll inside this
                       backend container (e.g. multica-backend-1) and print it
EOF
  exit 2
}

container=multica-postgres-1
url=""
domain=""
member=""
enroll=""
database=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --container) container=${2:?}; url=""; shift 2 ;;
    --url) url=${2:?}; container=""; shift 2 ;;
    --database) database=${2:?}; shift 2 ;;
    --email-domain) domain=${2:?}; shift 2 ;;
    --member) member=${2:?}; shift 2 ;;
    --enroll) enroll=${2:?}; shift 2 ;;
    *) usage ;;
  esac
done

# Both values are spliced into SQL literals below; keep them to plain
# address characters.
case "$domain" in
  *[!A-Za-z0-9.-]*) echo "invalid --email-domain" >&2; exit 2 ;;
esac
case "$member" in
  *[!A-Za-z0-9.@_+-]*) echo "invalid --member" >&2; exit 2 ;;
esac

# The four synthetic members in the snapshot.
demo_users="'b08e064b-284d-400c-b1f7-1005447d64e5', '0700c4cf-9e40-44fd-b0dd-2087810091c3', 'c5679c03-b8ef-435d-b78c-7635242aad86', '96ecde69-455c-4db9-80b0-1974494dd453'"
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

run_psql() {
  if [ -n "$url" ]; then
    psql "$url" -X -q -v ON_ERROR_STOP=1 "$@"
  else
    docker exec -i -e DEMO_DB="$database" "$container" \
      sh -c 'exec psql -U "$POSTGRES_USER" -d "${DEMO_DB:-$POSTGRES_DB}" -X -q -v ON_ERROR_STOP=1 "$@"' psql "$@"
  fi
}

{
  cat <<EOF
begin;
select set_config('demo.email_domain', '${domain}', true);
select set_config('demo.member', '${member}', true);
do \$\$
begin
  if exists (select 1 from workspace
             where id in ('fa3c5527-ac88-484f-850d-ce8d0f128ab8', 'ab740dea-2387-45d7-9622-7cf6c77d2788')
                or slug in ('boards-qa', 'boards-gallery')) then
    raise exception 'demo workspaces already exist; delete them in workspace settings first';
  end if;
  if exists (select 1 from "user" where id in (${demo_users})) then
    raise exception 'demo members already exist in this database';
  end if;
  if (select max(split_part(version, '_', 1)::int) from schema_migrations) < 871 then
    raise exception 'database schema is older than the snapshot (needs migration 871 or later)';
  end if;
end \$\$;
create schema demo_stage;
create table demo_stage.meta (anchor date not null);
EOF
  cat "$here/boards-demo.sql"
  cat "$here/load-finish.sql"
  echo "commit;"
} | run_psql -f -

echo "Loaded demo workspaces boards-qa and boards-gallery."

if [ -n "$enroll" ]; then
  emails=$(run_psql -At -c "select email from \"user\" where id in (${demo_users}) order by email")
  for email in $emails; do
    # password-enroll only writes into a private (0700) directory.
    if pw=$(docker exec "$enroll" sh -c 'd=$(mktemp -d) || exit 1; ./password-enroll -email "$1" -out "$d/pw" >/dev/null; s=$?; [ "$s" -ne 0 ] || cat "$d/pw"; rm -f "$d/pw"; rmdir "$d"; exit "$s"' sh "$email"); then
      echo "$email  initial password: $pw  (must be changed at first sign-in)"
    else
      echo "$email: password already set or enrollment failed" >&2
    fi
  done
fi
