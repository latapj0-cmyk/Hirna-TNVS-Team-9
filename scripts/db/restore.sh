#!/bin/sh
# Runs in a postgres:17 container that shares the network of the LOCAL restore database, so 127.0.0.1 is
# that database and nothing else can be reached by this script. Started by restore-verify.ps1.
set -eu
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PGDATABASE=postgres PGPASSWORD=postgres
PSQL="psql -X -qAt -v ON_ERROR_STOP=1"

[ "$($PSQL -c "select count(*) from pg_class where relnamespace = 'public'::regnamespace")" = 0 ] || { echo "ERROR: target is not blank"; exit 1; }

pg_restore --file=/tmp/public.sql /backup/public.dump
{
  echo 'begin;'
  # A new Supabase database grants more by default than this project does. Start from nothing.
  for kind in tables sequences functions; do
    echo "alter default privileges for role postgres in schema public revoke all on $kind from anon, authenticated, service_role;"
  done
  cat /backup/auth-data.sql                      # accounts first: profiles refer to them; no trigger yet
  # public already exists, and supabase_admin's default privileges come with the image.
  sed -e '/^CREATE SCHEMA public;$/d' -e '/^ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin /d' /tmp/public.sql
  cat /backup/auth-triggers.sql
  echo 'commit;'
} > /tmp/restore.sql
$PSQL -o /dev/null -f /tmp/restore.sql
echo "restore committed"

$PSQL -f /scripts/verify.sql > /results/restored-manifest.txt
# "uncovered" lines describe the source only: the local stack has no storage service.
grep -Ev '^(info|uncovered)\|' /backup/manifest.txt > /tmp/expected
grep -Ev '^(info|uncovered)\|' /results/restored-manifest.txt > /tmp/actual
failed=0
if grep '^uncovered|' /backup/manifest.txt | grep -qv '|0$'; then
  echo "FAIL  the source holds data this method does not back up:"; grep '^uncovered|' /backup/manifest.txt | grep -v '|0$'; failed=1
else
  echo "PASS  nothing outside the backup's coverage in the source"
fi
if diff /tmp/expected /tmp/actual > /results/differences.txt; then
  echo "PASS  manifest: $(wc -l < /tmp/expected) lines identical"
else
  echo "FAIL  manifest differs (< backup, > restored):"; cat /results/differences.txt; failed=1
fi

# The signup trigger must work, not merely exist. Rolled back.
fired=$($PSQL <<'SQL'
begin;
insert into auth.users (instance_id, id, aud, role, email)
values ('00000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111', 'authenticated', 'authenticated', 'trigger-check@restore.invalid');
select count(*) from public.profiles where id = '11111111-1111-1111-1111-111111111111' and not is_active;
rollback;
SQL
)
if [ "$fired" = 1 ]; then echo "PASS  signup trigger creates an inactive profile"; else echo "FAIL  signup trigger"; failed=1; fi

for section in schema rows booking money extension; do
  echo "--- $section"; grep "^$section|" /tmp/actual || true
done
echo "--- not covered (source)"; grep '^uncovered|' /backup/manifest.txt || true
exit $failed
