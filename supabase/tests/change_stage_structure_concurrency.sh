#!/usr/bin/env bash

# Exercise compatible release states: structure change races with schedule
# persistence while unpublished; on a separately published fixture, structure
# change is rejected while score correction succeeds. Swiss-round persistence
# is omitted because it requires publication and cannot race a structure edit.

set -u -o pipefail

readonly db_container_name='supabase_db_Sports_Tournament_Management'
readonly lock_seed='684033561924879125'
readonly waiter_timeout_seconds=30
readonly completion_timeout_tenths=600

docker_bin=''
db_container=''
tmp_dir=''
fixture_user_id=''
fixture_email=''
fixture_name_one=''
fixture_name_two=''
fixture_tournament_one=''
fixture_tournament_two=''
fixture_started='0'
session_a_tag=''
session_b_tag=''
session_a_pid=''
session_b_pid=''
session_a_reaped='0'
session_b_reaped='0'
session_a_status='-1'
session_b_status='-1'
response_ok=''
response_code=''
response_revision=''
response_count=''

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
    if kill -0 "$session_a_pid" 2>/dev/null; then
      kill "$session_a_pid" 2>/dev/null || true
    fi
    wait "$session_a_pid" 2>/dev/null || true
    session_a_reaped='1'
  fi
  if [[ -n "$session_b_pid" && "$session_b_reaped" == '0' ]]; then
    if kill -0 "$session_b_pid" 2>/dev/null; then
      kill "$session_b_pid" 2>/dev/null || true
    fi
    wait "$session_b_pid" 2>/dev/null || true
    session_b_reaped='1'
  fi

  if [[ -n "$db_container" ]]; then
    if [[ -n "$session_a_tag" || -n "$session_b_tag" ]]; then
      run_psql >/dev/null 2>&1 <<SQL || true
select pg_catalog.pg_terminate_backend(activity.pid)
from pg_catalog.pg_stat_activity as activity
where activity.application_name in ('$session_a_tag', '$session_b_tag')
  and activity.pid <> pg_catalog.pg_backend_pid();
SQL
    fi

    if [[ "$fixture_started" == '1' ]]; then
      run_psql >/dev/null 2>&1 <<SQL || final_status=1
begin;
set local session_replication_role = replica;
update public.tournaments
set is_public = false, published_at = null
where owner_id = '$fixture_user_id' and id = '$fixture_tournament_two'
  and public_slug = '$fixture_tournament_two';
set local session_replication_role = origin;
delete from public.tournaments
where owner_id = '$fixture_user_id'
  and (
    (id = '$fixture_tournament_one'
     and name = '$fixture_name_one'
     and public_slug = '$fixture_tournament_one')
    or
    (id = '$fixture_tournament_two'
     and name = '$fixture_name_two'
     and public_slug = '$fixture_tournament_two')
  );
delete from auth.users
where id = '$fixture_user_id'
  and email = '$fixture_email'
  and not exists (
    select 1 from public.tournaments as tournament
    where tournament.owner_id = '$fixture_user_id'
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

db_container=$("$docker_bin" ps --filter "name=^/${db_container_name}$" --format '{{.ID}}')
[[ "$db_container" =~ ^[0-9a-f]+$ ]] || fail 'local Supabase database container is unavailable'

required_rpcs=$(run_psql -Atc "select
  pg_catalog.to_regprocedure('public.change_stage_structure(uuid,uuid,uuid,bigint,jsonb)') is not null
  and pg_catalog.to_regprocedure('public.persist_tournament_schedule(uuid,bigint,jsonb)') is not null
  and pg_catalog.to_regprocedure('public.correct_match_score_v1(uuid,bigint,jsonb)') is not null") \
  || fail 'cannot verify required local RPCs'
[[ "$required_rpcs" == 't' ]] \
  || fail 'required local RPC migrations are not applied; apply the migration chain including 20260925100000_change_stage_structure.sql first'

fixture_ids=()
for _ in {1..41}; do
  fixture_ids+=("$(new_uuid)") || fail 'uuidgen or python3 is required for isolated fixtures'
done

uuid_pattern='^[0-9a-f-]{36}$'
for fixture_id in "${fixture_ids[@]}"; do
  [[ "$fixture_id" =~ $uuid_pattern ]] || fail 'UUID generator returned an invalid identifier'
done

fixture_user_id="${fixture_ids[0]}"
fixture_email="$fixture_user_id@example.test"

fixture_tournament_one="${fixture_ids[1]}"
fixture_division_one="${fixture_ids[2]}"
fixture_stage_one_one="${fixture_ids[3]}"
fixture_stage_one_two="${fixture_ids[4]}"
fixture_stage_one_three="${fixture_ids[5]}"
fixture_stage_one_four="${fixture_ids[6]}"
fixture_team_one_a="${fixture_ids[7]}"
fixture_team_one_b="${fixture_ids[8]}"
fixture_team_one_c="${fixture_ids[9]}"
fixture_team_one_d="${fixture_ids[10]}"
# S8a: a valid 4-stage chain needs 8 teams (8 -> 6 -> 4 -> 2).
fixture_team_one_e="${fixture_ids[37]}"
fixture_team_one_f="${fixture_ids[38]}"
fixture_team_one_g="${fixture_ids[39]}"
fixture_team_one_h="${fixture_ids[40]}"
fixture_court_one_a="${fixture_ids[11]}"
fixture_court_one_b="${fixture_ids[12]}"
fixture_day_one="${fixture_ids[13]}"
fixture_match_one_a="${fixture_ids[14]}"
fixture_match_one_b="${fixture_ids[15]}"
fixture_match_one_c="${fixture_ids[16]}"
fixture_match_one_d="${fixture_ids[17]}"
fixture_match_one_e="${fixture_ids[18]}"

fixture_tournament_two="${fixture_ids[19]}"
fixture_division_two="${fixture_ids[20]}"
fixture_stage_two_one="${fixture_ids[21]}"
fixture_stage_two_two="${fixture_ids[22]}"
fixture_stage_two_three="${fixture_ids[23]}"
fixture_stage_two_four="${fixture_ids[24]}"
fixture_team_two_a="${fixture_ids[25]}"
fixture_team_two_b="${fixture_ids[26]}"
fixture_team_two_c="${fixture_ids[27]}"
fixture_team_two_d="${fixture_ids[28]}"
fixture_court_two_a="${fixture_ids[29]}"
fixture_court_two_b="${fixture_ids[30]}"
fixture_day_two="${fixture_ids[31]}"
fixture_match_two_a="${fixture_ids[32]}"
fixture_match_two_b="${fixture_ids[33]}"
fixture_match_two_c="${fixture_ids[34]}"
fixture_match_two_d="${fixture_ids[35]}"

fixture_name_one="Schedule structure race $fixture_user_id"
fixture_name_two="Published score structure race $fixture_user_id"
session_a_tag="change_stage_A_$fixture_user_id"
session_b_tag="change_stage_B_$fixture_user_id"

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/change-stage-structure.XXXXXX") \
  || fail 'cannot create temporary directory'

existing_count="$(run_psql <<SQL
select
  (select pg_catalog.count(*) from auth.users where id = '$fixture_user_id' or email = '$fixture_email') +
  (select pg_catalog.count(*) from public.tournaments where id in ('$fixture_tournament_one', '$fixture_tournament_two') or public_slug in ('$fixture_tournament_one', '$fixture_tournament_two')) +
  (select pg_catalog.count(*) from public.divisions where id in ('$fixture_division_one', '$fixture_division_two')) +
  (select pg_catalog.count(*) from public.stages where id in ('$fixture_stage_one_one', '$fixture_stage_one_two', '$fixture_stage_one_three', '$fixture_stage_one_four', '$fixture_stage_two_one', '$fixture_stage_two_two', '$fixture_stage_two_three', '$fixture_stage_two_four')) +
  (select pg_catalog.count(*) from public.teams where id in ('$fixture_team_one_a', '$fixture_team_one_b', '$fixture_team_one_c', '$fixture_team_one_d', '$fixture_team_two_a', '$fixture_team_two_b', '$fixture_team_two_c', '$fixture_team_two_d')) +
  (select pg_catalog.count(*) from public.courts where id in ('$fixture_court_one_a', '$fixture_court_one_b', '$fixture_court_two_a', '$fixture_court_two_b')) +
  (select pg_catalog.count(*) from public.event_days where id in ('$fixture_day_one', '$fixture_day_two')) +
  (select pg_catalog.count(*) from public.matches where id in ('$fixture_match_one_a', '$fixture_match_one_b', '$fixture_match_one_c', '$fixture_match_one_d', '$fixture_match_one_e', '$fixture_match_two_a', '$fixture_match_two_b', '$fixture_match_two_c', '$fixture_match_two_d'));
SQL
)"
[[ "$existing_count" == '0' ]] || fail 'a generated fixture identifier already exists'
fixture_started='1'

run_psql >"$tmp_dir/fixture.out" <<SQL || fail 'cannot create same-tournament race fixtures'
begin;
insert into auth.users (id, email) values ('$fixture_user_id', '$fixture_email');

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('$fixture_tournament_one', '$fixture_user_id', '$fixture_name_one', '$fixture_tournament_one'),
  ('$fixture_tournament_two', '$fixture_user_id', '$fixture_name_two', '$fixture_tournament_two');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('$fixture_division_one', '$fixture_tournament_one', 'Open', 1),
  ('$fixture_division_two', '$fixture_tournament_two', 'Open', 1);

insert into public.courts (id, tournament_id, court_no) values
  ('$fixture_court_one_a', '$fixture_tournament_one', 1),
  ('$fixture_court_one_b', '$fixture_tournament_one', 2),
  ('$fixture_court_two_a', '$fixture_tournament_two', 1),
  ('$fixture_court_two_b', '$fixture_tournament_two', 2);

insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute) values
  ('$fixture_day_one', '$fixture_tournament_one', '2026-09-25', 1, 540, 1440),
  ('$fixture_day_two', '$fixture_tournament_two', '2026-09-25', 1, 540, 1440);

insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('$fixture_tournament_one', '$fixture_division_one', '$fixture_court_one_a', 1),
  ('$fixture_tournament_one', '$fixture_division_one', '$fixture_court_one_b', 2),
  ('$fixture_tournament_two', '$fixture_division_two', '$fixture_court_two_a', 1),
  ('$fixture_tournament_two', '$fixture_division_two', '$fixture_court_two_b', 2);

insert into public.division_days (tournament_id, division_id, event_day_id) values
  ('$fixture_tournament_one', '$fixture_division_one', '$fixture_day_one'),
  ('$fixture_tournament_two', '$fixture_division_two', '$fixture_day_two');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('$fixture_team_one_a', '$fixture_tournament_one', '$fixture_division_one', 'A', 1),
  ('$fixture_team_one_b', '$fixture_tournament_one', '$fixture_division_one', 'B', 2),
  ('$fixture_team_one_c', '$fixture_tournament_one', '$fixture_division_one', 'C', 3),
  ('$fixture_team_one_d', '$fixture_tournament_one', '$fixture_division_one', 'D', 4),
  ('$fixture_team_one_e', '$fixture_tournament_one', '$fixture_division_one', 'E', 5),
  ('$fixture_team_one_f', '$fixture_tournament_one', '$fixture_division_one', 'F', 6),
  ('$fixture_team_one_g', '$fixture_tournament_one', '$fixture_division_one', 'G', 7),
  ('$fixture_team_one_h', '$fixture_tournament_one', '$fixture_division_one', 'H', 8),
  ('$fixture_team_two_a', '$fixture_tournament_two', '$fixture_division_two', 'A', 1),
  ('$fixture_team_two_b', '$fixture_tournament_two', '$fixture_division_two', 'B', 2),
  ('$fixture_team_two_c', '$fixture_tournament_two', '$fixture_division_two', 'C', 3),
  ('$fixture_team_two_d', '$fixture_tournament_two', '$fixture_division_two', 'D', 4);

insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('$fixture_stage_one_one', '$fixture_tournament_one', '$fixture_division_one', 1, 'Swiss', 'swiss', '{"format":"swiss","roundCount":3,"advanceCount":6,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$fixture_stage_one_two', '$fixture_tournament_one', '$fixture_division_one', 2, 'Target', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$fixture_stage_one_three', '$fixture_tournament_one', '$fixture_division_one', 3, 'Later three', 'single_elim', '{"format":"single_elim","placementScope":2,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$fixture_stage_one_four', '$fixture_tournament_one', '$fixture_division_one', 4, 'Later four', 'single_elim', '{"format":"single_elim","placementScope":2,"advanceCount":null,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$fixture_stage_two_one', '$fixture_tournament_two', '$fixture_division_two', 1, 'Earlier', 'round_robin', '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$fixture_stage_two_two', '$fixture_tournament_two', '$fixture_division_two', 2, 'Target', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$fixture_stage_two_three', '$fixture_tournament_two', '$fixture_division_two', 3, 'Later three', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13}'),
  ('$fixture_stage_two_four', '$fixture_tournament_two', '$fixture_division_two', 4, 'Later four', 'single_elim', '{"format":"single_elim","placementScope":2,"pointsToWin":13}');

insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select stage_row.tournament_id, stage_row.division_id, stage_row.stage_id, team.id, 1, team.team_no
from (values
  ('$fixture_tournament_one'::uuid, '$fixture_division_one'::uuid, '$fixture_stage_one_one'::uuid),
  ('$fixture_tournament_one'::uuid, '$fixture_division_one'::uuid, '$fixture_stage_one_two'::uuid),
  ('$fixture_tournament_one'::uuid, '$fixture_division_one'::uuid, '$fixture_stage_one_three'::uuid),
  ('$fixture_tournament_one'::uuid, '$fixture_division_one'::uuid, '$fixture_stage_one_four'::uuid),
  ('$fixture_tournament_two'::uuid, '$fixture_division_two'::uuid, '$fixture_stage_two_one'::uuid),
  ('$fixture_tournament_two'::uuid, '$fixture_division_two'::uuid, '$fixture_stage_two_two'::uuid),
  ('$fixture_tournament_two'::uuid, '$fixture_division_two'::uuid, '$fixture_stage_two_three'::uuid),
  ('$fixture_tournament_two'::uuid, '$fixture_division_two'::uuid, '$fixture_stage_two_four'::uuid)
) as stage_row(tournament_id, division_id, stage_id)
join public.teams as team
  on team.tournament_id = stage_row.tournament_id
 and team.division_id = stage_row.division_id;

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, score_a, score_b, court_no, scheduled_at, status, match_no
) values
  ('$fixture_match_one_a', '$fixture_tournament_one', '$fixture_division_one', '$fixture_stage_one_one', 'swiss:r1:m1', 1, '$fixture_team_one_a', '$fixture_team_one_d', null, null, 1, '2026-09-25T09:00:00+08:00', 'pending', 1),
  ('$fixture_match_one_b', '$fixture_tournament_one', '$fixture_division_one', '$fixture_stage_one_one', 'swiss:r1:m2', 1, '$fixture_team_one_b', '$fixture_team_one_c', null, null, 2, '2026-09-25T09:00:00+08:00', 'pending', 2),
  ('$fixture_match_one_c', '$fixture_tournament_one', '$fixture_division_one', '$fixture_stage_one_two', 'rr:g1:r1:m1', 1, '$fixture_team_one_a', '$fixture_team_one_b', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending', 3),
  ('$fixture_match_one_d', '$fixture_tournament_one', '$fixture_division_one', '$fixture_stage_one_three', 'se:r1:m1', 1, '$fixture_team_one_a', '$fixture_team_one_b', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending', 4),
  ('$fixture_match_one_e', '$fixture_tournament_one', '$fixture_division_one', '$fixture_stage_one_four', 'se:r1:m1', 1, '$fixture_team_one_c', '$fixture_team_one_d', null, null, 2, '2026-09-25T10:00:00+08:00', 'pending', 5),
  ('$fixture_match_two_a', '$fixture_tournament_two', '$fixture_division_two', '$fixture_stage_two_one', 'rr:g1:r1:m1', 1, '$fixture_team_two_a', '$fixture_team_two_b', null, null, 1, '2026-09-25T09:00:00+08:00', 'pending', 1),
  ('$fixture_match_two_b', '$fixture_tournament_two', '$fixture_division_two', '$fixture_stage_two_two', 'rr:g1:r1:m1', 1, '$fixture_team_two_a', '$fixture_team_two_b', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending', 2),
  ('$fixture_match_two_c', '$fixture_tournament_two', '$fixture_division_two', '$fixture_stage_two_three', 'se:r1:m1', 1, '$fixture_team_two_a', '$fixture_team_two_b', null, null, 1, '2026-09-25T10:00:00+08:00', 'pending', 3),
  ('$fixture_match_two_d', '$fixture_tournament_two', '$fixture_division_two', '$fixture_stage_two_four', 'se:r1:m1', 1, '$fixture_team_two_c', '$fixture_team_two_d', null, null, 2, '2026-09-25T10:00:00+08:00', 'pending', 4);
commit;
SQL

# All settings and matches now exist. Only the score-race fixture is published;
# postgres bypasses setting-table locks for this isolated state transition.
run_psql <<SQL || fail 'cannot mark the score-race fixture published'
set session_replication_role = replica;
update public.tournaments
set published_at = pg_catalog.now(), is_public = true
where id = '$fixture_tournament_two';
set session_replication_role = origin;
SQL

structure_payload='{"format":"single_elim","config":{"format":"single_elim","placementScope":4,"advanceCount":4,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}}'
schedule_payload="$(cat <<JSON
{"version":1,"stages":[{"stage_id":"$fixture_stage_one_two","replace_entries":false,"matches":[{"match_key":"rr:g1:r1:m1","round_no":1,"group_no":1,"team_a_id":"$fixture_team_one_a","team_b_id":"$fixture_team_one_b","court_no":1,"scheduled_at":"2026-09-25T10:00:00+08:00","exact_time":true,"conditional":false,"match_no":6}],"entries":[]}]}
JSON
)"
score_payload_one="$(cat <<JSON
{"version":1,"target":{"expected":{"id":"$fixture_match_two_a","tournament_id":"$fixture_tournament_two","division_id":"$fixture_division_two","stage_id":"$fixture_stage_two_one","match_key":"rr:g1:r1:m1","team_a_id":"$fixture_team_two_a","team_b_id":"$fixture_team_two_b","score_a":null,"score_b":null,"end_scores":null,"status":"pending"},"next":{"score_a":13,"score_b":7,"end_scores":null,"status":"done"}}}
JSON
)"

read_revision() {
  run_psql -Atc "select schedule_revision from public.tournaments where id = '$1'"
}

read_response_fields() {
  local response_file="$1"
  [[ -s "$response_file" ]] || fail "missing RPC response in $response_file"
  IFS='|' read -r response_ok response_code response_revision response_count <"$response_file"
  [[ "$response_ok" == 'true' || "$response_ok" == 'false' ]] \
    || fail "invalid RPC response in $response_file"
}

wait_for_a_lock() {
  local lock_seen=''
  for _ in {1..80}; do
    lock_seen=$(run_psql -Atc "select exists (select 1 from pg_catalog.pg_locks as lock_row join pg_catalog.pg_stat_activity as activity on activity.pid = lock_row.pid where activity.application_name = '$session_a_tag' and lock_row.locktype = 'advisory' and lock_row.granted)") \
      || fail 'cannot observe Session A advisory lock'
    [[ "$lock_seen" == 't' ]] && return 0
    sleep 0.1
  done
  fail 'Session A did not acquire the tournament advisory lock'
}

run_race() {
  local kind="$1"
  local tournament_id="$2"
  local division_id="$3"
  local target_stage_id="$4"
  local expected_revision=''
  local expected_next_revision=''
  local a_query=''
  local b_query=''
  local a_ok=''
  local a_code=''
  local a_revision=''
  local a_count=''
  local b_ok=''
  local b_code=''
  local b_revision=''
  local b_count=''
  local final_state=''
  local expected_state=''
  local elapsed_tenths=0

  expected_revision=$(read_revision "$tournament_id") || fail "cannot read revision for $kind race"
  [[ "$expected_revision" =~ ^[0-9]+$ ]] || fail "invalid initial revision for $kind race"
  expected_next_revision=$((expected_revision + 1))

  a_query="select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''), coalesce(result->>'clearedMatchCount','')) from (select public.change_stage_structure('$tournament_id', '$division_id', '$target_stage_id', $expected_revision, '$structure_payload'::jsonb) as result) as response(result);"
  if [[ "$kind" == 'structure-schedule' ]]; then
    b_query="select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''), coalesce(result->>'match_count','')) from (select public.persist_tournament_schedule('$tournament_id', $expected_revision, '$schedule_payload'::jsonb) as result) as response(result);"
  else
    b_query="select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''), coalesce(result->>'updated_match_count','')) from (select public.correct_match_score_v1('$tournament_id', $expected_revision, '$score_payload_one'::jsonb) as result) as response(result);"
  fi

  run_psql >"$tmp_dir/$kind-session-a.out" 2>"$tmp_dir/$kind-session-a.err" <<SQL &
set application_name = '$session_a_tag';
begin;
do \$do\$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('$tournament_id', $lock_seed::bigint)
  );
end;
\$do\$;
set local stm.race_waiter_tag = '$session_b_tag';
do \$do\$
declare
  deadline timestamptz := pg_catalog.clock_timestamp() + interval '$waiter_timeout_seconds seconds';
begin
  loop
    -- pg_stat_activity is snapshotted per transaction; refresh it each pass.
    perform pg_catalog.pg_stat_clear_snapshot();
    if exists (
      select 1
      from pg_catalog.pg_stat_activity as activity
      where activity.application_name = pg_catalog.current_setting('stm.race_waiter_tag', true)
        and activity.wait_event_type = 'Lock'
        and activity.wait_event = 'advisory'
    ) then
      return;
    end if;
    if pg_catalog.clock_timestamp() >= deadline then
      raise exception 'timed out waiting for competing writer to block on tournament lock';
    end if;
    perform pg_catalog.pg_sleep(0.05);
  end loop;
end;
\$do\$;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
$a_query
commit;
SQL
  session_a_pid=$!

  wait_for_a_lock

  run_psql >"$tmp_dir/$kind-session-b.out" 2>"$tmp_dir/$kind-session-b.err" <<SQL &
set application_name = '$session_b_tag';
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
$b_query
commit;
SQL
  session_b_pid=$!

  while kill -0 "$session_a_pid" 2>/dev/null || kill -0 "$session_b_pid" 2>/dev/null; do
    sleep 0.1
    elapsed_tenths=$((elapsed_tenths + 1))
    (( elapsed_tenths < completion_timeout_tenths )) \
      || fail "$kind race did not complete within $((completion_timeout_tenths / 10)) seconds"
  done

  wait "$session_a_pid"
  session_a_status=$?
  session_a_reaped='1'
  wait "$session_b_pid"
  session_b_status=$?
  session_b_reaped='1'
  [[ "$session_b_status" == '0' ]] || fail "$kind Session B failed; inspect $tmp_dir/$kind-session-b.err"

  read_response_fields "$tmp_dir/$kind-session-b.out"
  b_ok="$response_ok"
  b_code="$response_code"
  b_revision="$response_revision"
  b_count="$response_count"

  if [[ "$kind" == 'structure-schedule' ]]; then
    [[ "$session_a_status" == '0' ]] || fail "$kind Session A failed; inspect $tmp_dir/$kind-session-a.err"
    read_response_fields "$tmp_dir/$kind-session-a.out"
    a_ok="$response_ok"
    a_code="$response_code"
    a_revision="$response_revision"
    a_count="$response_count"
    [[ "$a_ok" == 'true' && "$a_revision" == "$expected_next_revision" ]] \
      || fail "$kind Session A did not commit exactly one revision: $a_ok|$a_code|$a_revision|$a_count"
    [[ "$b_ok" == 'false' && "$b_code" == 'stale_revision' ]] \
      || fail "$kind Session B was not rejected as stale: $b_ok|$b_code|$b_revision|$b_count"

    final_state=$(run_psql -Atc "select pg_catalog.concat_ws('|', tournament.schedule_revision, (select stage.format::text from public.stages as stage where stage.id = '$target_stage_id'), (select pg_catalog.count(*) from public.matches as match where match.stage_id in ('$target_stage_id', '$fixture_stage_one_three', '$fixture_stage_one_four')), (select pg_catalog.count(*) from public.stage_entries as entry where entry.stage_id in ('$target_stage_id', '$fixture_stage_one_three', '$fixture_stage_one_four')), (select pg_catalog.count(*) from public.matches as match where match.stage_id = '$fixture_stage_one_one'), (select match.status::text || ':' || coalesce(match.score_a::text,'null') || ':' || coalesce(match.score_b::text,'null') from public.matches as match where match.id = '$fixture_match_one_a'), (select match.status::text || ':' || coalesce(match.score_a::text,'null') || ':' || coalesce(match.score_b::text,'null') from public.matches as match where match.id = '$fixture_match_one_b')) from public.tournaments as tournament where tournament.id = '$tournament_id'") \
      || fail 'cannot verify structure-versus-schedule final state'
    expected_state="$expected_next_revision|single_elim|0|0|2|pending:null:null|pending:null:null"  # S7b clears affected-stage entries
    [[ "$final_state" == "$expected_state" ]] \
      || fail "structure/schedule race left a partial or multiply-revisioned state: $final_state"
    [[ "$a_count" == '3' ]] || fail "structure writer did not report exactly three cleared matches: $a_count"
    printf '%s\n' 'PASS: change_stage_structure committed; schedule persistence returned stale_revision; revision advanced once and no stage rows were partially replaced'
  else
    if [[ "$session_a_status" == '0' ]]; then
      read_response_fields "$tmp_dir/$kind-session-a.out"
      a_ok="$response_ok"
      a_code="$response_code"
      [[ "$a_ok" == 'false' && "$a_code" == 'tournament_published' ]] \
        || fail "published structure edit did not report tournament_published: $a_ok|$a_code"
    else
      grep -q 'tournament_published' "$tmp_dir/$kind-session-a.err" \
        || fail "published structure edit failed for an unexpected reason; inspect $tmp_dir/$kind-session-a.err"
    fi
    [[ "$b_ok" == 'true' && "$b_revision" == "$expected_next_revision" ]] \
      || fail "$kind score correction did not commit exactly one revision: $b_ok|$b_code|$b_revision|$b_count"

    final_state=$(run_psql -Atc "select pg_catalog.concat_ws('|', tournament.schedule_revision, (select stage.format::text from public.stages as stage where stage.id = '$target_stage_id'), (select pg_catalog.count(*) from public.matches as match where match.stage_id in ('$target_stage_id', '$fixture_stage_two_three', '$fixture_stage_two_four')), (select pg_catalog.count(*) from public.stage_entries as entry where entry.stage_id in ('$target_stage_id', '$fixture_stage_two_three', '$fixture_stage_two_four')), (select match.status::text || ':' || coalesce(match.score_a::text,'null') || ':' || coalesce(match.score_b::text,'null') from public.matches as match where match.id = '$fixture_match_two_a'), (select match.status::text || ':' || coalesce(match.score_a::text,'null') || ':' || coalesce(match.score_b::text,'null') from public.matches as match where match.id = '$fixture_match_two_b'), (select pg_catalog.count(*) from public.stage_entries as entry where entry.stage_id = '$target_stage_id')) from public.tournaments as tournament where tournament.id = '$tournament_id'") \
      || fail 'cannot verify score-correction race final state'
    expected_state="$expected_next_revision|round_robin|3|12|done:13:7|pending:null:null|4"
    [[ "$final_state" == "$expected_state" ]] \
      || fail "published structure/score race left a partial or multiply-revisioned state: $final_state"
    printf '%s\n' 'PASS: published change_stage_structure was rejected; score correction committed once and all structure rows stayed intact'
  fi
}

run_race 'structure-schedule' \
  "$fixture_tournament_one" "$fixture_division_one" \
  "$fixture_stage_one_two"

run_race 'published-score' \
  "$fixture_tournament_two" "$fixture_division_two" \
  "$fixture_stage_two_two"
