#!/usr/bin/env bash

# Create both lifecycle fixtures and all of their settings while unpublished.
# Then publish only the cancellation fixture; the publish-versus-schedule race
# must start unpublished so both RPCs are valid competitors.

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
fixture_tournament_cancel=''
fixture_tournament_publish=''
fixture_division_cancel=''
fixture_division_publish=''
fixture_stage_cancel=''
fixture_stage_publish=''
fixture_team_cancel_a=''
fixture_team_cancel_b=''
fixture_team_publish_a=''
fixture_team_publish_b=''
fixture_court_cancel=''
fixture_court_publish=''
fixture_event_day_cancel=''
fixture_event_day_publish=''
fixture_match_cancel=''
fixture_match_publish=''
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
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local session_replication_role = replica;
update public.tournaments
set is_public = false, published_at = null
where owner_id = '$fixture_user_id'
  and id in ('$fixture_tournament_cancel', '$fixture_tournament_publish')
  and public_slug in ('$fixture_tournament_cancel', '$fixture_tournament_publish');
set local session_replication_role = origin;
delete from public.tournaments
where owner_id = '$fixture_user_id'
  and id in ('$fixture_tournament_cancel', '$fixture_tournament_publish')
  and public_slug in ('$fixture_tournament_cancel', '$fixture_tournament_publish');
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
  pg_catalog.to_regprocedure('public.publish_tournament(uuid,bigint)') is not null
  and pg_catalog.to_regprocedure('public.cancel_tournament(uuid,bigint,text)') is not null
  and pg_catalog.to_regprocedure('public.persist_tournament_schedule(uuid,bigint,jsonb)') is not null
  and pg_catalog.to_regprocedure('public.correct_match_score_v1(uuid,bigint,jsonb)') is not null") \
  || fail 'cannot verify required local RPCs'
[[ "$required_rpcs" == 't' ]] \
  || fail 'apply the migration chain through 20260925120000_publish_lifecycle.sql before running this concurrency test'

fixture_ids=()
for _ in {1..17}; do
  fixture_ids+=("$(new_uuid)") || fail 'uuidgen or python3 is required for isolated fixtures'
done

uuid_pattern='^[0-9a-f-]{36}$'
for fixture_id in "${fixture_ids[@]}"; do
  [[ "$fixture_id" =~ $uuid_pattern ]] || fail 'UUID generator returned an invalid identifier'
done

fixture_user_id="${fixture_ids[0]}"
fixture_email="$fixture_user_id@example.test"
fixture_tournament_cancel="${fixture_ids[1]}"
fixture_tournament_publish="${fixture_ids[2]}"
fixture_division_cancel="${fixture_ids[3]}"
fixture_division_publish="${fixture_ids[4]}"
fixture_stage_cancel="${fixture_ids[5]}"
fixture_stage_publish="${fixture_ids[6]}"
fixture_team_cancel_a="${fixture_ids[7]}"
fixture_team_cancel_b="${fixture_ids[8]}"
fixture_team_publish_a="${fixture_ids[9]}"
fixture_team_publish_b="${fixture_ids[10]}"
fixture_match_cancel="${fixture_ids[11]}"
fixture_match_publish="${fixture_ids[12]}"
fixture_court_cancel="${fixture_ids[13]}"
fixture_court_publish="${fixture_ids[14]}"
fixture_event_day_cancel="${fixture_ids[15]}"
fixture_event_day_publish="${fixture_ids[16]}"
fixture_name_cancel="Cancel score race $fixture_user_id"
fixture_name_publish="Publish schedule race $fixture_user_id"
session_a_tag="publish_lifecycle_A_$fixture_user_id"
session_b_tag="publish_lifecycle_B_$fixture_user_id"

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/publish-lifecycle.XXXXXX") \
  || fail 'cannot create temporary directory'

existing_count="$(run_psql <<SQL
select
  (select pg_catalog.count(*) from auth.users where id = '$fixture_user_id' or email = '$fixture_email') +
  (select pg_catalog.count(*) from public.tournaments where id in ('$fixture_tournament_cancel', '$fixture_tournament_publish') or public_slug in ('$fixture_tournament_cancel', '$fixture_tournament_publish')) +
  (select pg_catalog.count(*) from public.divisions where id in ('$fixture_division_cancel', '$fixture_division_publish')) +
  (select pg_catalog.count(*) from public.stages where id in ('$fixture_stage_cancel', '$fixture_stage_publish')) +
  (select pg_catalog.count(*) from public.teams where id in ('$fixture_team_cancel_a', '$fixture_team_cancel_b', '$fixture_team_publish_a', '$fixture_team_publish_b')) +
  (select pg_catalog.count(*) from public.matches where id in ('$fixture_match_cancel', '$fixture_match_publish')) +
  (select pg_catalog.count(*) from public.courts where id in ('$fixture_court_cancel', '$fixture_court_publish')) +
  (select pg_catalog.count(*) from public.event_days where id in ('$fixture_event_day_cancel', '$fixture_event_day_publish'));
SQL
)"
[[ "$existing_count" == '0' ]] || fail 'a generated fixture identifier already exists'
fixture_started='1'

run_psql >"$tmp_dir/fixture.out" <<SQL || fail 'cannot create lifecycle race fixtures'
begin;
insert into auth.users (id, email) values ('$fixture_user_id', '$fixture_email');
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';

insert into public.tournaments (id, owner_id, name, public_slug) values
  ('$fixture_tournament_cancel', '$fixture_user_id', '$fixture_name_cancel', '$fixture_tournament_cancel'),
  ('$fixture_tournament_publish', '$fixture_user_id', '$fixture_name_publish', '$fixture_tournament_publish');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('$fixture_division_cancel', '$fixture_tournament_cancel', 'Open', 1),
  ('$fixture_division_publish', '$fixture_tournament_publish', 'Open', 1);

insert into public.courts (id, tournament_id, court_no, name) values
  ('$fixture_court_cancel', '$fixture_tournament_cancel', 1, 'Court 1'),
  ('$fixture_court_publish', '$fixture_tournament_publish', 1, 'Court 1');

insert into public.event_days (
  id, tournament_id, day_date, day_order, start_minute, end_minute
) values
  ('$fixture_event_day_cancel', '$fixture_tournament_cancel', '2026-09-25', 1, 540, 1440),
  ('$fixture_event_day_publish', '$fixture_tournament_publish', '2026-09-25', 1, 540, 1440);

insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('$fixture_tournament_cancel', '$fixture_division_cancel', '$fixture_court_cancel', 1),
  ('$fixture_tournament_publish', '$fixture_division_publish', '$fixture_court_publish', 1);

insert into public.division_days (tournament_id, division_id, event_day_id) values
  ('$fixture_tournament_cancel', '$fixture_division_cancel', '$fixture_event_day_cancel'),
  ('$fixture_tournament_publish', '$fixture_division_publish', '$fixture_event_day_publish');

insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values
  ('$fixture_stage_cancel', '$fixture_tournament_cancel', '$fixture_division_cancel', 1, 'Round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$fixture_stage_publish', '$fixture_tournament_publish', '$fixture_division_publish', 1, 'Round robin', 'round_robin', '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');

insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('$fixture_team_cancel_a', '$fixture_tournament_cancel', '$fixture_division_cancel', 'A', 1),
  ('$fixture_team_cancel_b', '$fixture_tournament_cancel', '$fixture_division_cancel', 'B', 2),
  ('$fixture_team_publish_a', '$fixture_tournament_publish', '$fixture_division_publish', 'A', 1),
  ('$fixture_team_publish_b', '$fixture_tournament_publish', '$fixture_division_publish', 'B', 2);

insert into public.stage_entries (
  tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage
) values
  ('$fixture_tournament_cancel', '$fixture_division_cancel', '$fixture_stage_cancel', '$fixture_team_cancel_a', 1, 1),
  ('$fixture_tournament_cancel', '$fixture_division_cancel', '$fixture_stage_cancel', '$fixture_team_cancel_b', 1, 2),
  ('$fixture_tournament_publish', '$fixture_division_publish', '$fixture_stage_publish', '$fixture_team_publish_a', 1, 1),
  ('$fixture_tournament_publish', '$fixture_division_publish', '$fixture_stage_publish', '$fixture_team_publish_b', 1, 2);

insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional, status, match_no
) values
  ('$fixture_match_cancel', '$fixture_tournament_cancel', '$fixture_division_cancel', '$fixture_stage_cancel', 'rr:g1:r1:m1', 1, 1, '$fixture_team_cancel_a', '$fixture_team_cancel_b', 1, '2026-09-25T09:00:00+08:00', true, false, 'pending', 1),
  ('$fixture_match_publish', '$fixture_tournament_publish', '$fixture_division_publish', '$fixture_stage_publish', 'rr:g1:r1:m1', 1, 1, '$fixture_team_publish_a', '$fixture_team_publish_b', 1, '2026-09-25T09:00:00+08:00', true, false, 'pending', 1);

-- All settings, entries and matches are now created. This postgres-only state
-- transition publishes only the cancellation-race fixture after its setup.
set session_replication_role = replica;
update public.tournaments
set is_public = true, published_at = pg_catalog.now()
where id = '$fixture_tournament_cancel';
set session_replication_role = origin;
commit;
SQL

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

wait_for_holder_lock() {
  local lock_seen=''
  for _ in {1..80}; do
    lock_seen=$(run_psql -Atc "select exists (
      select 1
      from pg_catalog.pg_locks as lock_row
      join pg_catalog.pg_stat_activity as activity on activity.pid = lock_row.pid
      where activity.application_name = '$session_a_tag'
        and lock_row.locktype = 'advisory'
        and lock_row.granted
    )") || fail 'cannot observe Session A advisory lock'
    [[ "$lock_seen" == 't' ]] && return 0
    sleep 0.1
  done
  fail 'Session A did not acquire the tournament advisory lock'
}

run_race() {
  local kind="$1"
  local tournament_id="$2"
  local expected_revision=''
  local expected_next_revision=''
  local a_query=''
  local b_query=''
  local score_payload=''
  local schedule_payload=''
  local final_state=''
  local expected_state=''
  local elapsed_tenths=0

  session_a_pid=''
  session_b_pid=''
  session_a_reaped='0'
  session_b_reaped='0'
  session_a_status='-1'
  session_b_status='-1'

  expected_revision=$(read_revision "$tournament_id") || fail "cannot read initial revision for $kind race"
  [[ "$expected_revision" =~ ^[0-9]+$ ]] || fail "invalid initial revision for $kind race"
  expected_next_revision=$((expected_revision + 1))

  if [[ "$kind" == 'cancel-score' ]]; then
    score_payload="$(cat <<JSON
{"version":1,"target":{"expected":{"id":"$fixture_match_cancel","tournament_id":"$fixture_tournament_cancel","division_id":"$fixture_division_cancel","stage_id":"$fixture_stage_cancel","match_key":"rr:g1:r1:m1","team_a_id":"$fixture_team_cancel_a","team_b_id":"$fixture_team_cancel_b","score_a":null,"score_b":null,"end_scores":null,"status":"pending"},"next":{"score_a":13,"score_b":7,"end_scores":null,"status":"done"}}}
JSON
)"
    a_query="select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''), coalesce(result->>'clearedMatchCount','')) from (select public.cancel_tournament('$fixture_tournament_cancel', $expected_revision, '$fixture_name_cancel') as result) as response(result);"
    b_query="select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''), coalesce(result->>'updated_match_count','')) from (select public.correct_match_score_v1('$fixture_tournament_cancel', $expected_revision, '$score_payload'::jsonb) as result) as response(result);"
  else
    schedule_payload="$(cat <<JSON
{"version":1,"stages":[{"stage_id":"$fixture_stage_publish","replace_entries":false,"matches":[{"match_key":"rr:g1:r1:m1","round_no":1,"group_no":1,"team_a_id":"$fixture_team_publish_a","team_b_id":"$fixture_team_publish_b","court_no":1,"scheduled_at":"2026-09-25T09:00:00+08:00","exact_time":true,"conditional":false,"match_no":1}],"entries":[]}]}
JSON
)"
    a_query="select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''), coalesce(result->>'publishedAt','')) from (select public.publish_tournament('$fixture_tournament_publish', $expected_revision) as result) as response(result);"
    b_query="select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''), coalesce(result->>'match_count','')) from (select public.persist_tournament_schedule('$fixture_tournament_publish', $expected_revision, '$schedule_payload'::jsonb) as result) as response(result);"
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
      raise exception 'timed out waiting for the competing writer to block on the tournament lock';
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

  wait_for_holder_lock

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
  [[ "$session_a_status" == '0' ]] || fail "$kind Session A failed; inspect $tmp_dir/$kind-session-a.err"
  [[ "$session_b_status" == '0' ]] || fail "$kind Session B failed; inspect $tmp_dir/$kind-session-b.err"

  read_response_fields "$tmp_dir/$kind-session-a.out"
  local a_ok="$response_ok"
  local a_code="$response_code"
  local a_revision="$response_revision"
  read_response_fields "$tmp_dir/$kind-session-b.out"
  local b_ok="$response_ok"
  local b_code="$response_code"

  [[ "$a_ok" == 'true' && "$a_revision" == "$expected_next_revision" ]] \
    || fail "$kind Session A did not commit exactly one revision: $a_ok|$a_code|$a_revision"
  [[ "$b_ok" == 'false' && "$b_code" == 'stale_revision' ]] \
    || fail "$kind Session B was not rejected as stale: $b_ok|$b_code"

  if [[ "$kind" == 'cancel-score' ]]; then
    final_state=$(run_psql -Atc "select pg_catalog.concat_ws('|', tournament.schedule_revision, tournament.is_public, tournament.published_at is not null, (select pg_catalog.count(*) from public.matches where tournament_id = '$fixture_tournament_cancel'), (select pg_catalog.count(*) from public.stage_entries where tournament_id = '$fixture_tournament_cancel'), (select pg_catalog.count(*) from public.tournament_cancellations where tournament_id = '$fixture_tournament_cancel'), (select cancellation.cleared_match_count || ':' || cancellation.scored_match_count || ':' || pg_catalog.jsonb_array_length(cancellation.matches_snapshot) || ':' || pg_catalog.jsonb_array_length(cancellation.entries_snapshot) from public.tournament_cancellations as cancellation where cancellation.tournament_id = '$fixture_tournament_cancel'), (select pg_catalog.concat_ws(':', cancellation.matches_snapshot -> 0 ->> 'status', coalesce(cancellation.matches_snapshot -> 0 ->> 'score_a', 'null'), coalesce(cancellation.matches_snapshot -> 0 ->> 'score_b', 'null')) from public.tournament_cancellations as cancellation where cancellation.tournament_id = '$fixture_tournament_cancel')) from public.tournaments as tournament where tournament.id = '$fixture_tournament_cancel'") \
      || fail 'cannot verify cancel versus score-correction final state'
    expected_state="$expected_next_revision|f|f|0|0|1|1:0:1:2|pending:null:null"
    [[ "$final_state" == "$expected_state" ]] \
      || fail "cancel/score race left a partial or multiply-revisioned state: $final_state"
    printf '%s\n' 'PASS: cancel_tournament won the score-correction race; correction returned stale_revision; audit snapshot is complete and revision advanced once'
  else
    final_state=$(run_psql -Atc "select pg_catalog.concat_ws('|', tournament.schedule_revision, tournament.is_public, tournament.published_at is not null, (select pg_catalog.count(*) from public.matches as match where match.tournament_id = '$fixture_tournament_publish'), (select (match.court_no = 1 and match.scheduled_at = '2026-09-25T09:00:00+08:00'::timestamptz and match.status = 'pending')::text from public.matches as match where match.tournament_id = '$fixture_tournament_publish'), (select pg_catalog.count(*) from public.stage_entries where tournament_id = '$fixture_tournament_publish') ) from public.tournaments as tournament where tournament.id = '$fixture_tournament_publish'") \
      || fail 'cannot verify publish versus schedule-generation final state'
    expected_state="$expected_next_revision|t|t|1|true|2"
    [[ "$final_state" == "$expected_state" ]] \
      || fail "publish/schedule race left a partial or multiply-revisioned state: $final_state"
    printf '%s\n' 'PASS: publish_tournament won the schedule-generation race; persist_tournament_schedule returned stale_revision; schedule stayed intact and revision advanced once'
  fi
}

run_race 'cancel-score' "$fixture_tournament_cancel"
run_race 'publish-schedule' "$fixture_tournament_publish"
