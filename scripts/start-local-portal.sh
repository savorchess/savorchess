#!/usr/bin/env bash
set -euo pipefail
umask 077

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

# Disposable staging cluster using a Unix socket in a private directory.
benchmark=${1:-}
case "$benchmark" in
  '') state_dir=${SAVORCHESS_LOCAL_DB_DIR:-$PWD/interno/portal-local} ;;
  --quick-load-test|--full-load-test|--carga-rapida|--carga-completa)
    mkdir -p -- "$PWD/.carga"
    state_dir=$(mktemp -d "$PWD/.carga/run.XXXXXX")
    printf 'Dedicated test database directory: %s\n' "$state_dir"
    trap 'pg_ctl -D "$state_dir/data" -m fast -w stop >/dev/null 2>&1 || true' EXIT
    ;;
  *) printf 'Unknown option: %s\n' "$benchmark" >&2; exit 2 ;;
esac
db_port=55432
db_name=savorchess_dev
admin=savor_setup_local

mkdir -p -- "$state_dir"
if [[ ! -O "$state_dir" || $(stat -c '%a' "$state_dir") != 700 ]]; then
  printf 'Use a data directory you own with mode 700: %s\n' "$state_dir" >&2
  exit 1
fi
state_dir=$(cd -- "$state_dir" && pwd -P)
db_dir=$state_dir/data
if [[ ! -s "$db_dir/PG_VERSION" ]]; then
  initdb -D "$db_dir" -U "$admin" --encoding=UTF8 --auth-local=trust --auth-host=scram-sha-256
fi
if ! pg_ctl -D "$db_dir" status >/dev/null; then
  pg_ctl -D "$db_dir" -l "$state_dir/postgres.log" \
    -o "-c listen_addresses='' -p $db_port -k '$state_dir'" -w start
fi

client=(-h "$state_dir" -p "$db_port" -U "$admin")
query=(psql -X -v ON_ERROR_STOP=1 "${client[@]}")
if [[ -z $("${query[@]}" -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = 'savorchess_dev'") ]]; then
  createdb "${client[@]}" "$db_name"
fi
query+=(-d "$db_name")
if [[ -z $("${query[@]}" -Atc "SELECT to_regclass('savor.migrations')") ]]; then
  "${query[@]}" -f server/db/migrations/001-library.sql
fi
if [[ -z $("${query[@]}" -Atc 'SELECT 1 FROM savor.migrations WHERE version = 2') ]]; then
  "${query[@]}" -f server/db/migrations/002-library-revision.sql
fi
if [[ -z $("${query[@]}" -Atc 'SELECT 1 FROM savor.migrations WHERE version = 3') ]]; then
  "${query[@]}" -f server/db/migrations/003-link-accounts.sql
fi
if [[ -z $("${query[@]}" -Atc 'SELECT 1 FROM savor.migrations WHERE version = 4') ]]; then
  "${query[@]}" -f server/db/migrations/004-merge-accounts.sql
fi
if [[ -z $("${query[@]}" -Atc 'SELECT 1 FROM savor.migrations WHERE version = 5') ]]; then
  "${query[@]}" -f server/db/migrations/005-delete-account.sql
fi
if [[ -z $("${query[@]}" -Atc 'SELECT 1 FROM savor.migrations WHERE version = 6') ]]; then
  "${query[@]}" -f server/db/migrations/006-messages.sql
fi
"${query[@]}" <<'SQL'
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'savor_auth_dev') THEN
        CREATE ROLE savor_auth_dev LOGIN IN ROLE savor_auth;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'savor_library_dev') THEN
        CREATE ROLE savor_library_dev LOGIN IN ROLE savor_library;
    END IF;
END
$$;
SQL
"${query[@]}" -f server/db/check-isolation.sql

export SAVORCHESS_LOCAL_TEST=1
export SAVORCHESS_LOCAL_PG_SOCKET="$state_dir/.s.PGSQL.$db_port"
export SAVORCHESS_AUTH_DATABASE_URL="postgresql://savor_auth_dev@localhost/$db_name"
export SAVORCHESS_LIBRARY_DATABASE_URL="postgresql://savor_library_dev@localhost/$db_name"
if [[ -n "$benchmark" ]]; then
  export SAVORCHESS_PORT=4184
  node scripts/benchmark-local-portal.mjs "$benchmark" "$state_dir"
  exit
fi
printf '\nOpen http://127.0.0.1:%s/landing/ after the portal starts.\n\n' "${SAVORCHESS_PORT:-4173}"
exec npm run start:portal
