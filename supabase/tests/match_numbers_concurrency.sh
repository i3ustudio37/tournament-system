#!/usr/bin/env bash

set -u -o pipefail

readonly db_container_name='supabase_db_Sports_Tournament_Management'
readonly lock_seed='684033561924879125'
readonly waiter_timeout_tenths=300
readonly completion_timeout_tenths=600

docker_bin=''
db_container=''
tmp_dir=''
fixture_started='0'
fixture_user_id=''
fixture_tournament_id=''
fixture_division_id=''
fixture_stage_id=''
fixture_team_a_id=''
fixture_team_b_id=''
fixture_team_c_id=''
fixture_team_d_id=''
fixture_court_one_id=''
fixture_court_two_id=''
fixture_event_day_id=''
session_a_tag=''
session_b_tag=''
session_a_pid=''
session_b_pid=''
session_a_reaped='0'
session_b_reaped='0'

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

new_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr '[:upper:]' '[:lower:]'
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import uuid; print(uuid.uuid4())'
  else
    return 1
  fi
}

run_psql() {
  "$docker_bin" exec -i "$db_container" \
    psql -X -qAt -v ON_ERROR_STOP=1 --no-password -U postgres -d postgres "$@"
}

cleanup() {
  local original_status=$?
  local final_status=$original_status
  trap - EXIT INT TERM HUP

  if [[ -n "$session_a_pid" && "$session_a_reaped" == '0' ]]; then
    kill "$session_a_pid" 2>/dev/null || true
    wait "$session_a_pid" 2>/dev/null || true
  fi
  if [[ -n "$session_b_pid" && "$session_b_reaped" == '0' ]]; then
    kill "$session_b_pid" 2>/dev/null || true
    wait "$session_b_pid" 2>/dev/null || true
  fi
  if [[ -n "$db_container" ]]; then
    run_psql >/dev/null 2>&1 <<SQL || true
select pg_catalog.pg_terminate_backend(activity.pid)
from pg_catalog.pg_stat_activity as activity
where activity.application_name in ('$session_a_tag', '$session_b_tag')
  and activity.pid <> pg_catalog.pg_backend_pid();
SQL
    if [[ "$fixture_started" == '1' ]]; then
      run_psql >/dev/null 2>&1 <<SQL || final_status=1
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
delete from public.tournaments
where id = '$fixture_tournament_id'
  and owner_id = '$fixture_user_id'
  and name = 'Match numbers concurrency $fixture_user_id'
  and public_slug = '$fixture_tournament_id';
delete from auth.users
where id = '$fixture_user_id'
  and email = '$fixture_user_id@example.test'
  and not exists (
    select 1 from public.tournaments where owner_id = '$fixture_user_id'
  );
commit;
SQL
    fi
  fi
  [[ -z "$tmp_dir" ]] || rm -rf -- "$tmp_dir"
  if (( original_status == 0 && final_status != 0 )); then
    exit "$final_status"
  fi
  exit "$original_status"
}
trap cleanup EXIT INT TERM HUP

if command -v docker >/dev/null 2>&1; then
  docker_bin="$(command -v docker)"
else
  docker_bin='/Applications/Docker.app/Contents/Resources/bin/docker'
fi
[[ -x "$docker_bin" ]] || fail 'Docker CLI is unavailable'
db_container="$("$docker_bin" ps --filter "name=^/${db_container_name}$" --format '{{.ID}}')"
[[ "$db_container" =~ ^[0-9a-f]+$ ]] || fail 'local Supabase database container is unavailable'

fixture_user_id="$(new_uuid)" || fail 'uuidgen or python3 is required'
fixture_tournament_id="$(new_uuid)" || fail 'cannot generate tournament id'
fixture_division_id="$(new_uuid)" || fail 'cannot generate division id'
fixture_stage_id="$(new_uuid)" || fail 'cannot generate stage id'
fixture_team_a_id="$(new_uuid)" || fail 'cannot generate team id'
fixture_team_b_id="$(new_uuid)" || fail 'cannot generate team id'
fixture_team_c_id="$(new_uuid)" || fail 'cannot generate team id'
fixture_team_d_id="$(new_uuid)" || fail 'cannot generate team id'
fixture_court_one_id="$(new_uuid)" || fail 'cannot generate court id'
fixture_court_two_id="$(new_uuid)" || fail 'cannot generate court id'
fixture_event_day_id="$(new_uuid)" || fail 'cannot generate event-day id'
session_a_tag="match_numbers_a_${fixture_tournament_id//-/}"
session_b_tag="match_numbers_b_${fixture_tournament_id//-/}"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/match-numbers-concurrency.XXXXXX")" \
  || fail 'cannot create temporary directory'

existing_count="$(run_psql <<SQL
select
  (select pg_catalog.count(*) from auth.users where id = '$fixture_user_id' or email = '$fixture_user_id@example.test') +
  (select pg_catalog.count(*) from public.tournaments where id = '$fixture_tournament_id' or public_slug = '$fixture_tournament_id') +
  (select pg_catalog.count(*) from public.divisions where id = '$fixture_division_id') +
  (select pg_catalog.count(*) from public.stages where id = '$fixture_stage_id');
SQL
)" || fail 'cannot check generated fixture ids'
[[ "$existing_count" == '0' ]] || fail 'a generated fixture identifier already exists'
fixture_started='1'

run_psql >"$tmp_dir/fixture.out" 2>"$tmp_dir/fixture.err" <<SQL || fail 'cannot create schedule-persist fixture'
begin;
insert into auth.users (id, email) values ('$fixture_user_id', '$fixture_user_id@example.test');
insert into public.tournaments (id, owner_id, name, public_slug)
values ('$fixture_tournament_id', '$fixture_user_id', 'Match numbers concurrency $fixture_user_id', '$fixture_tournament_id');
insert into public.divisions (id, tournament_id, name, division_order)
values ('$fixture_division_id', '$fixture_tournament_id', 'Open', 1);
insert into public.courts (id, tournament_id, court_no) values
  ('$fixture_court_one_id', '$fixture_tournament_id', 1),
  ('$fixture_court_two_id', '$fixture_tournament_id', 2);
insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute)
values ('$fixture_event_day_id', '$fixture_tournament_id', '2026-09-28', 1, 540, 1440);
insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_court_one_id', 1),
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_court_two_id', 2);
insert into public.division_days (tournament_id, division_id, event_day_id)
values ('$fixture_tournament_id', '$fixture_division_id', '$fixture_event_day_id');
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('$fixture_team_a_id', '$fixture_tournament_id', '$fixture_division_id', 'A', 1),
  ('$fixture_team_b_id', '$fixture_tournament_id', '$fixture_division_id', 'B', 2),
  ('$fixture_team_c_id', '$fixture_tournament_id', '$fixture_division_id', 'C', 3),
  ('$fixture_team_d_id', '$fixture_tournament_id', '$fixture_division_id', 'D', 4);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
values ('$fixture_stage_id', '$fixture_tournament_id', '$fixture_division_id', 1,
  'Round robin', 'round_robin',
  '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
commit;
SQL

expected_revision="$(run_psql -c "select schedule_revision from public.tournaments where id = '$fixture_tournament_id'")" \
  || fail 'cannot read starting revision'
[[ "$expected_revision" =~ ^[0-9]+$ ]] || fail 'starting revision is invalid'
expected_next_revision=$((expected_revision + 1))
payload_a="$(cat <<JSON
{"version":1,"stages":[{"stage_id":"$fixture_stage_id","replace_entries":false,"matches":[{"match_key":"rr:g1:r1:m1","round_no":1,"group_no":1,"team_a_id":"$fixture_team_a_id","team_b_id":"$fixture_team_b_id","court_no":1,"scheduled_at":"2026-09-28T09:00:00+08:00","exact_time":true,"conditional":false,"match_no":1},{"match_key":"rr:g1:r1:m2","round_no":1,"group_no":1,"team_a_id":"$fixture_team_c_id","team_b_id":"$fixture_team_d_id","court_no":2,"scheduled_at":"2026-09-28T09:00:00+08:00","exact_time":true,"conditional":false,"match_no":2}],"entries":[]}]}
JSON
)"
payload_b="$(cat <<JSON
{"version":1,"stages":[{"stage_id":"$fixture_stage_id","replace_entries":false,"matches":[{"match_key":"rr:g1:r1:m3","round_no":1,"group_no":1,"team_a_id":"$fixture_team_a_id","team_b_id":"$fixture_team_b_id","court_no":1,"scheduled_at":"2026-09-28T09:00:00+08:00","exact_time":true,"conditional":false,"match_no":1},{"match_key":"rr:g1:r1:m4","round_no":1,"group_no":1,"team_a_id":"$fixture_team_c_id","team_b_id":"$fixture_team_d_id","court_no":2,"scheduled_at":"2026-09-28T09:00:00+08:00","exact_time":true,"conditional":false,"match_no":2}],"entries":[]}]}
JSON
)"

run_psql >"$tmp_dir/session-a.out" 2>"$tmp_dir/session-a.err" <<SQL &
set application_name = '$session_a_tag';
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''))
from (select public.persist_tournament_schedule('$fixture_tournament_id', $expected_revision, '$payload_a'::jsonb) as result) as response;
do \$do\$
begin
  perform pg_catalog.pg_sleep(3);
end;
\$do\$;
commit;
SQL
session_a_pid=$!

lock_seen=''
for _ in {1..100}; do
  lock_seen="$(run_psql -c "select exists (
    select 1 from pg_catalog.pg_locks as lock_row
    join pg_catalog.pg_stat_activity as activity on activity.pid = lock_row.pid
    where activity.application_name = '$session_a_tag'
      and lock_row.locktype = 'advisory' and lock_row.granted
  )")" || fail 'cannot inspect Session A tournament lock'
  [[ "$lock_seen" == 't' ]] && break
  sleep 0.1
done
[[ "$lock_seen" == 't' ]] || fail 'Session A did not acquire the tournament lock'

run_psql >"$tmp_dir/session-b.out" 2>"$tmp_dir/session-b.err" <<SQL &
set application_name = '$session_b_tag';
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''))
from (select public.persist_tournament_schedule('$fixture_tournament_id', $expected_revision, '$payload_b'::jsonb) as result) as response;
commit;
SQL
session_b_pid=$!

waiter_seen=''
for ((attempt=0; attempt<waiter_timeout_tenths; attempt++)); do
  waiter_seen="$(run_psql -c "select exists (
    select 1 from pg_catalog.pg_stat_activity as activity
    where activity.application_name = '$session_b_tag'
      and activity.wait_event_type = 'Lock' and activity.wait_event = 'advisory'
  )")" || fail 'cannot inspect Session B lock wait'
  [[ "$waiter_seen" == 't' ]] && break
  sleep 0.1
done
[[ "$waiter_seen" == 't' ]] || fail 'Session B did not wait for the tournament lock'

elapsed_tenths=0
while kill -0 "$session_a_pid" 2>/dev/null || kill -0 "$session_b_pid" 2>/dev/null; do
  sleep 0.1
  elapsed_tenths=$((elapsed_tenths + 1))
  (( elapsed_tenths < completion_timeout_tenths )) || fail 'concurrent persist calls timed out'
done
wait "$session_a_pid" || fail "Session A failed; inspect $tmp_dir/session-a.err"
session_a_reaped='1'
wait "$session_b_pid" || fail "Session B failed; inspect $tmp_dir/session-b.err"
session_b_reaped='1'

[[ -s "$tmp_dir/session-a.out" && -s "$tmp_dir/session-b.out" ]] || fail 'an RPC response is missing'
IFS='|' read -r a_ok a_code a_revision <"$tmp_dir/session-a.out"
IFS='|' read -r b_ok b_code b_revision <"$tmp_dir/session-b.out"
[[ "$a_ok" == 'true' && "$a_revision" == "$expected_next_revision" ]] \
  || fail "Session A did not commit once: $a_ok|$a_code|$a_revision"
[[ "$b_ok" == 'false' && "$b_code" == 'stale_revision' ]] \
  || fail "Session B was not stale: $b_ok|$b_code|$b_revision"

verification="$(run_psql <<SQL
select case when
  (select schedule_revision = $expected_next_revision from public.tournaments where id = '$fixture_tournament_id')
  and (select count(*) = 2 from public.matches where tournament_id = '$fixture_tournament_id')
  and (select count(distinct match_no) = 2 from public.matches where tournament_id = '$fixture_tournament_id')
  and (select array_agg(match_no order by match_no) = array[1,2] from public.matches where tournament_id = '$fixture_tournament_id')
then 'MATCH_NUMBERS_CONCURRENCY_OK' else 'MATCH_NUMBERS_CONCURRENCY_FAILED' end;
SQL
)" || fail 'cannot verify final match-number state'
[[ "$verification" == 'MATCH_NUMBERS_CONCURRENCY_OK' ]] \
  || fail 'final state has duplicate numbers, partial rows, or an incorrect revision'

printf 'PASS: one concurrent persist committed; the other returned stale_revision; the tournament has unique match numbers\n'
