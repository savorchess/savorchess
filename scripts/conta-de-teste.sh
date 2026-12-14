#!/usr/bin/env bash
# Local test accounts without Lichess or Google. Works only on the disposable local database.
# Usage: scripts/conta-de-teste.sh criar [Nome]   -> creates the account, a 1 h session and 2 messages
#        scripts/conta-de-teste.sh listar         -> lists local accounts
#        scripts/conta-de-teste.sh apagar [Nome]  -> deletes the account and everything in it
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
state_dir=${SAVORCHESS_LOCAL_DB_DIR:-$PWD/interno/portal-local}
[[ -S "$state_dir/.s.PGSQL.55432" ]] || { echo "Local database is not running. Start: bash scripts/start-local-portal.sh" >&2; exit 1; }
sql=(psql -X -v ON_ERROR_STOP=1 -q -h "$state_dir" -p 55432 -U savor_setup_local -d savorchess_dev)
action=${1:-}; name=${2:-Teste}
case "$action" in
  criar)
    token=$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')
    "${sql[@]}" -v name="$name" -v token="$token" <<'SQL'
DELETE FROM savor.accounts WHERE display_name = :'name';
WITH a AS (INSERT INTO savor.accounts (display_name) VALUES (:'name') RETURNING id),
s AS (INSERT INTO savor.sessions (token_hash, account_id, expires_at)
      SELECT sha256(convert_to(:'token', 'UTF8')), id, now() + interval '1 hour' FROM a)
INSERT INTO savor.messages (account_id, title, body)
SELECT id, t, b FROM a, (VALUES ('Bem-vindo', 'Conta de teste local.'), ('Novidade', 'Mensagem de exemplo.')) m(t, b);
SQL
    echo "Account '$name' created. Open http://127.0.0.1:4173/landing/ , press F12, and run in the Console:"
    echo "  document.cookie='savorchess-session=$token; path=/'; location='/portal/'"
    ;;
  listar) "${sql[@]}" -c "SELECT display_name, created_at FROM savor.accounts ORDER BY created_at" ;;
  apagar) "${sql[@]}" -c "DELETE FROM savor.accounts WHERE display_name = '${name//\'/}'" ;;
  *) echo "Usage: $0 criar|listar|apagar [Name]" >&2; exit 2 ;;
esac
