#!/usr/bin/env bash
# #48 / M11: a privileged change to the court-sharing settings yields to a
# schedule RPC in flight instead of breaking it.
#
#   supabase/tests/court_sharing_policy_lock_concurrency.sh
#
# Session A holds the tournament's advisory lock (what lock_owned_tournament
# takes for every owner RPC) for a few seconds. Session B, as postgres, then
# changes court_sharing: it must fail at once with 55P03 tournament_busy
# rather than wait (a wait would deadlock with the RPC's own row update) or
# bump the revision under the RPC. After A commits, the same change succeeds.
#
# Commits on purpose (two real sessions); the fixture is removed on exit.
set -u -o pipefail

readonly container='supabase_db_Sports_Tournament_Management'
readonly seed='684033561924879125'
readonly user_id='f4800000-0000-4000-8000-0000000000c1'
readonly tournament_id='f4810000-0000-4000-8000-0000000000c1'

psql_run() {
  docker exec -i "$container" psql -U postgres -d postgres -X -q -A -t -v ON_ERROR_STOP=1 "$@"
}

cleanup() {
  [ -n "${holder_pid:-}" ] && kill "$holder_pid" 2>/dev/null
  psql_run -c "delete from public.tournaments where id = '$tournament_id'; delete from auth.users where id = '$user_id';" >/dev/null 2>&1
}
trap cleanup EXIT

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

cleanup
psql_run -c "
  insert into auth.users (id, email) values ('$user_id', 'court-sharing-lock-concurrency@example.test');
  insert into public.tournaments (id, owner_id, name, public_slug)
  values ('$tournament_id', '$user_id', 'Lock concurrency', 'court-lock-48-cc');
" >/dev/null || fail 'fixture insert'

key="pg_catalog.hashtextextended('$tournament_id', ${seed}::bigint)"

# Session A: hold the lock like an owner RPC would, then commit.
psql_run -c "begin; select pg_catalog.pg_advisory_xact_lock($key); select pg_catalog.pg_sleep(6); commit;" >/dev/null &
holder_pid=$!

for _ in $(seq 1 50); do
  held="$(psql_run -c "select count(*) from pg_catalog.pg_locks where locktype = 'advisory' and granted and objsubid = 1
    and classid::bigint = (($key >> 32) & 4294967295) and objid::bigint = ($key & 4294967295);")"
  [ "$held" = "1" ] && break
  sleep 0.1
done
[ "$held" = "1" ] || fail 'session A never took the lock'

# Session B: the privileged change must fail fast with tournament_busy.
start=$(date +%s)
out="$(psql_run -c "set lock_timeout = '10s'; update public.tournaments set court_sharing = 'sequential' where id = '$tournament_id';" 2>&1)"
status=$?
elapsed=$(( $(date +%s) - start ))
[ "$status" -ne 0 ] || fail "the change went through while the lock was held: $out"
printf '%s\n' "$out" | grep -q 'tournament_busy' || fail "unexpected error: $out"
[ "$elapsed" -le 2 ] || fail "the change waited ${elapsed}s instead of failing at once"
echo "ok 1 - a privileged change fails at once with tournament_busy while the lock is held"

revision="$(psql_run -c "select court_sharing || '|' || schedule_revision from public.tournaments where id = '$tournament_id';")"
[ "$revision" = "alternate|0" ] || fail "the refused change left $revision"
echo "ok 2 - and leaves the settings and revision untouched"

wait "$holder_pid"; holder_pid=''
psql_run -c "update public.tournaments set court_sharing = 'sequential' where id = '$tournament_id';" >/dev/null \
  || fail 'the change failed after the lock was released'
revision="$(psql_run -c "select court_sharing || '|' || schedule_revision from public.tournaments where id = '$tournament_id';")"
[ "$revision" = "sequential|1" ] || fail "after release got $revision"
echo "ok 3 - once the RPC commits the same change applies and bumps the revision once"
echo "1..3"
echo "PASS"
