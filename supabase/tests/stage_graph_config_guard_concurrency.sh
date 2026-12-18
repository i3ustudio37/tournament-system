#!/usr/bin/env bash

set -u -o pipefail

readonly fixture_user_id='00000000-0000-4000-8000-00000000c310'
readonly fixture_tournament_id='10000000-0000-4000-8000-00000000c310'
readonly fixture_division_id='20000000-0000-4000-8000-00000000c310'
readonly fixture_stage_one_id='50000000-0000-4000-8000-00000000c311'
readonly fixture_stage_two_id='50000000-0000-4000-8000-00000000c312'
readonly fixture_match_id='70000000-0000-4000-8000-00000000c310'
readonly db_container_name='supabase_db_Sports_Tournament_Management'

docker_bin=''
db_container=''
tmp_dir=''
session_a_pid=''

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

run_psql() {
  "$docker_bin" exec -i "$db_container" \
    psql -X -v ON_ERROR_STOP=1 --no-password -U postgres -d postgres
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP

  if [[ -n "$session_a_pid" ]] && kill -0 "$session_a_pid" 2>/dev/null; then
    kill "$session_a_pid" 2>/dev/null || true
    wait "$session_a_pid" 2>/dev/null || true
  fi

  if [[ -n "$db_container" ]]; then
    run_psql >/dev/null 2>&1 <<SQL || true
delete from public.tournaments where id = '$fixture_tournament_id';
delete from auth.users where id = '$fixture_user_id';
SQL
  fi

  [[ -z "$tmp_dir" ]] || rm -rf "$tmp_dir"
  exit "$status"
}
trap cleanup EXIT INT TERM HUP

if command -v docker >/dev/null 2>&1; then
  docker_bin="$(command -v docker)"
else
  docker_bin='/Applications/Docker.app/Contents/Resources/bin/docker'
fi
[[ -x "$docker_bin" ]] || fail 'Docker CLI is unavailable'

db_container="$($docker_bin ps --filter "name=^/${db_container_name}$" --format '{{.ID}}')"
[[ "$db_container" =~ ^[0-9a-f]+$ ]] || fail 'local Supabase database container is unavailable'

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/stage-graph-guard.XXXXXX")" || fail 'cannot create temp directory'

run_psql >"$tmp_dir/fixture.out" <<SQL || fail 'cannot create fixture'
insert into auth.users (id, email)
values ('$fixture_user_id', 'stage-graph-concurrency@example.test');
insert into public.tournaments (id, owner_id, name, public_slug)
values ('$fixture_tournament_id', '$fixture_user_id', 'Stage graph concurrency', 'stage-graph-concurrency');
insert into public.divisions (id, tournament_id, name, division_order)
values ('$fixture_division_id', '$fixture_tournament_id', 'Open', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
values
  ('$fixture_stage_one_id', '$fixture_tournament_id', '$fixture_division_id', 1,
   'Qualifying', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2}'),
  ('$fixture_stage_two_id', '$fixture_tournament_id', '$fixture_division_id', 2,
   'Final', 'single_elim', '{"format":"single_elim","placementScope":2}');
SQL

# Session A models atomic schedule persistence: it owns the tournament lock,
# inserts the successor-stage match, and keeps the transaction open long enough
# for the stage editor to contend on the same lock.
run_psql >"$tmp_dir/session-a.out" 2>"$tmp_dir/session-a.err" <<SQL &
set application_name = 'stage_graph_guard_A';
begin;
select pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('$fixture_tournament_id', 684033561924879125::bigint)
);
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, status
) values (
  '$fixture_match_id', '$fixture_tournament_id', '$fixture_division_id',
  '$fixture_stage_two_id', 'se:r1:m1', 1, 'pending'
);
select pg_catalog.pg_sleep(8);
commit;
SQL
session_a_pid=$!

ready=0
for _ in {1..40}; do
  if [[ "$(run_psql 2>/dev/null <<'SQL'
\set QUIET 1
\pset tuples_only on
\pset format unaligned
select count(*) from pg_catalog.pg_stat_activity
where application_name = 'stage_graph_guard_A'
  and query like '%pg_sleep(8)%'
  and state = 'active';
SQL
)" == '1' ]]; then
    ready=1
    break
  fi
  sleep 0.1
done
(( ready == 1 )) || fail 'schedule writer did not reach its lock-holding window'

# Session B is the exact formerly-racy edit: the current stage has no matches,
# but its direct successor is being scheduled concurrently.  It must wait for A
# and then reject from the committed state instead of slipping through.
set +e
run_psql >"$tmp_dir/session-b.out" 2>"$tmp_dir/session-b.err" <<SQL
set statement_timeout = '10s';
update public.stages
set config = pg_catalog.jsonb_set(config, '{advanceCount}', '4'::jsonb)
where id = '$fixture_stage_one_id';
SQL
session_b_status=$?
set -e

wait "$session_a_pid" || fail 'schedule writer failed'
session_a_pid=''

(( session_b_status != 0 )) || fail 'concurrent graph edit unexpectedly succeeded'
grep -q 'stage_graph_locked' "$tmp_dir/session-b.err" \
  || fail 'concurrent graph edit did not return the stable guard error'

verification="$(run_psql <<SQL
\set QUIET 1
\pset tuples_only on
\pset format unaligned
select case when
  (select config ->> 'advanceCount' from public.stages where id = '$fixture_stage_one_id') = '2'
  and exists (select 1 from public.matches where id = '$fixture_match_id')
then 'ATOMIC_GUARD_OK' else 'ATOMIC_GUARD_FAILED' end;
SQL
)"
[[ "$verification" == 'ATOMIC_GUARD_OK' ]] || fail 'final graph/config state is inconsistent'

printf 'PASS: concurrent successor scheduling committed and graph edit failed with stage_graph_locked\n'
