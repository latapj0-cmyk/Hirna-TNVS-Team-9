#!/bin/sh
# Runs inside the postgres:17 container, started by backup.ps1. Reads only; writes files to /backup.
# Connection comes from PGHOST, PGPORT, PGUSER, PGDATABASE, PGSSLMODE and PGPASSWORD.
set -eu
PSQL="psql -X -qAt -v ON_ERROR_STOP=1"
cd /backup

echo "manifest (before)"
$PSQL -f /scripts/verify.sql > manifest-before.txt

echo "public schema and data"
pg_dump --format=custom --schema=public --file=public.dump
pg_dump --schema=public --schema-only --file=public-schema.sql   # readable reference copy

echo "accounts"
pg_dump --data-only --column-inserts --table=auth.users --table=auth.identities --file=auth-data.sql

echo "triggers on auth tables"
# Empty search_path, so function names are written with their schema. A public-only dump omits these.
$PSQL -c "set search_path = ''" -c "select pg_get_triggerdef(t.oid) || ';' from pg_trigger t
  join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
  where not t.tgisinternal and c.relnamespace = 'auth'::regnamespace and p.pronamespace = 'public'::regnamespace" > auth-triggers.sql
[ -s auth-triggers.sql ] || { echo "ERROR: no signup trigger found"; exit 1; }

echo "roles (reference only, no passwords)"
pg_dumpall --roles-only --no-role-passwords --file=roles-reference.sql || echo "note: role listing unavailable"

echo "manifest (after)"
$PSQL -f /scripts/verify.sql > manifest-after.txt
cmp -s manifest-before.txt manifest-after.txt || { echo "ERROR: the database changed during the backup. Run it again."; exit 1; }
mv manifest-before.txt manifest.txt
rm manifest-after.txt

sha256sum public.dump public-schema.sql auth-data.sql auth-triggers.sql manifest.txt > SHA256SUMS
[ -f roles-reference.sql ] && sha256sum roles-reference.sql >> SHA256SUMS
pg_restore --list public.dump > /dev/null   # the archive is readable
echo "backup files written"
