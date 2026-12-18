#!/usr/bin/env bash
# push B P5a (M22) debounce race: two transactions adjust the SAME match of a
# published tournament at the same time. Session A holds the tournament
# advisory lock (the one adjust_match_v1 takes), waits until session B is
# blocked on it, then adjusts court 1 -> 2 and 10:00 -> 10:30 and commits;
# B then adjusts court 2 -> 3 and 10:30 -> 11:00. Expected: both succeed, and
# exactly ONE open 'match_changed' push_outbox row exists for the match, with
# prev_court_no/prev_scheduled_at the EARLIEST old values (court 1, 10:00).
#
# Commits on purpose (do NOT run through scripts/pgtap-rollback-run.sh). It
# touches only its own fixture: a fresh auth user and a tournament named
# "p5a-e2e concurrency <uuid>" on a Taipei day 30 days ahead (so the minutely
# job never expires the row mid-run; not_before is 2 minutes out, so it is not
# POSTed either). The cleanup deletes the tournament (push_outbox rows cascade)
# and the user. Run: bash supabase/tests/match_change_concurrency.sh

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
fixture_tournament_id=''
fixture_division_id=''
fixture_stage_id=''
fixture_team_a_id=''
fixture_team_b_id=''
fixture_court_id=''
fixture_court2_id=''
fixture_court3_id=''
fixture_event_day_id=''
fixture_match_id=''
fixture_name=''
fixture_started='0'
session_a_tag=''
session_b_tag=''
session_a_pid=''
session_b_pid=''
session_a_reaped='0'
session_b_reaped='0'
session_a_status='-1'
session_b_status='-1'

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
  for session_pid in "$session_a_pid" "$session_b_pid"; do
    if [[ -n "$session_pid" ]] && kill -0 "$session_pid" 2>/dev/null; then
      kill "$session_pid" 2>/dev/null || true
      wait "$session_pid" 2>/dev/null || true
    fi
  done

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
update public.tournaments
set is_public = false, published_at = null
where id = '$fixture_tournament_id'
  and owner_id = '$fixture_user_id'
  and public_slug = '$fixture_tournament_id';
delete from public.tournaments
where id = '$fixture_tournament_id'
  and owner_id = '$fixture_user_id'
  and public_slug = '$fixture_tournament_id';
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
  pg_catalog.to_regprocedure('public.adjust_match_v1(uuid,uuid,uuid,bigint,integer,timestamp with time zone,boolean)') is not null
  and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'push_outbox' and column_name = 'prev_court_no')") \
  || fail 'cannot verify required local RPCs'
[[ "$required_rpcs" == 't' ]] \
  || fail 'apply the migration chain through 20261027090000_match_change_push.sql (M22) before running this concurrency test'

wait_for_session_a_lock() {
  local lock_seen=''
  for _ in {1..80}; do
    lock_seen=$(run_psql -Atc "select exists (
      select 1
      from pg_catalog.pg_locks as lock_row
      join pg_catalog.pg_stat_activity as activity on activity.pid = lock_row.pid
      where activity.application_name = '$session_a_tag'
        and lock_row.locktype = 'advisory'
        and lock_row.granted
    )") || fail 'cannot observe the session A advisory lock'
    [[ "$lock_seen" == 't' ]] && return 0
    sleep 0.1
  done
  fail 'session A did not acquire the tournament advisory lock'
}

fixture_ids=()
for _ in {1..11}; do
  fixture_ids+=("$(new_uuid)") || fail 'uuidgen or python3 is required for isolated fixtures'
done

uuid_pattern='^[0-9a-f-]{36}$'
for fixture_id in "${fixture_ids[@]}"; do
  [[ "$fixture_id" =~ $uuid_pattern ]] || fail 'UUID generator returned an invalid identifier'
done

fixture_user_id="${fixture_ids[0]}"
fixture_email="$fixture_user_id@example.test"
fixture_tournament_id="${fixture_ids[1]}"
fixture_division_id="${fixture_ids[2]}"
fixture_stage_id="${fixture_ids[3]}"
fixture_team_a_id="${fixture_ids[4]}"
fixture_team_b_id="${fixture_ids[5]}"
fixture_court_id="${fixture_ids[6]}"
fixture_event_day_id="${fixture_ids[7]}"
fixture_match_id="${fixture_ids[8]}"
fixture_court2_id="${fixture_ids[9]}"
fixture_court3_id="${fixture_ids[10]}"
fixture_name="p5a-e2e concurrency $fixture_user_id"
session_a_tag="match_change_adjust_A_$fixture_user_id"
session_b_tag="match_change_adjust_B_$fixture_user_id"

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/match-change.XXXXXX") \
  || fail 'cannot create temporary directory'

fixture_day=$(run_psql -Atc "select ((pg_catalog.now() at time zone 'Asia/Taipei')::date + 30)::text") \
  || fail 'cannot compute the fixture day'
[[ "$fixture_day" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || fail 'invalid fixture day'

existing_count="$(run_psql <<SQL
select
  (select pg_catalog.count(*) from auth.users where id = '$fixture_user_id' or email = '$fixture_email') +
  (select pg_catalog.count(*) from public.tournaments where id = '$fixture_tournament_id' or public_slug = '$fixture_tournament_id') +
  (select pg_catalog.count(*) from public.divisions where id = '$fixture_division_id') +
  (select pg_catalog.count(*) from public.stages where id = '$fixture_stage_id') +
  (select pg_catalog.count(*) from public.teams where id in ('$fixture_team_a_id', '$fixture_team_b_id')) +
  (select pg_catalog.count(*) from public.matches where id = '$fixture_match_id') +
  (select pg_catalog.count(*) from public.courts where id in ('$fixture_court_id', '$fixture_court2_id', '$fixture_court3_id')) +
  (select pg_catalog.count(*) from public.event_days where id = '$fixture_event_day_id');
SQL
)"
[[ "$existing_count" == '0' ]] || fail 'a generated fixture identifier already exists'
fixture_started='1'

run_psql >"$tmp_dir/fixture.out" <<SQL || fail 'cannot create match-change race fixtures'
begin;
insert into auth.users (id, email) values ('$fixture_user_id', '$fixture_email');
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';

insert into public.tournaments (id, owner_id, name, public_slug)
values ('$fixture_tournament_id', '$fixture_user_id', '$fixture_name', '$fixture_tournament_id');
insert into public.divisions (id, tournament_id, name, division_order)
values ('$fixture_division_id', '$fixture_tournament_id', 'Open', 1);
insert into public.courts (id, tournament_id, court_no, name) values
  ('$fixture_court_id', '$fixture_tournament_id', 1, 'Court 1'),
  ('$fixture_court2_id', '$fixture_tournament_id', 2, 'Court 2'),
  ('$fixture_court3_id', '$fixture_tournament_id', 3, 'Court 3');
insert into public.event_days (
  id, tournament_id, day_date, day_order, start_minute, end_minute
) values ('$fixture_event_day_id', '$fixture_tournament_id', '$fixture_day', 1, 540, 1440);
insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_court_id', 1),
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_court2_id', 2),
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_court3_id', 3);
insert into public.division_days (tournament_id, division_id, event_day_id)
values ('$fixture_tournament_id', '$fixture_division_id', '$fixture_event_day_id');
insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values (
  '$fixture_stage_id', '$fixture_tournament_id', '$fixture_division_id', 1,
  'Round robin', 'round_robin',
  '{"format":"round_robin","groupCount":1,"advanceCount":2,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'
);
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('$fixture_team_a_id', '$fixture_tournament_id', '$fixture_division_id', 'A', 1),
  ('$fixture_team_b_id', '$fixture_tournament_id', '$fixture_division_id', 'B', 2);
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
  team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional, status
) values (
  '$fixture_match_id', '$fixture_tournament_id', '$fixture_division_id', '$fixture_stage_id',
  'rr:g1:r1:m1', 1, 1, '$fixture_team_a_id', '$fixture_team_b_id', 1,
  '${fixture_day}T10:00:00+08:00', true, false, 'pending'
);

commit;
SQL

run_psql >/dev/null <<SQL || fail 'cannot publish the isolated concurrency fixture'
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
select public.publish_tournament(
  '$fixture_tournament_id',
  (select schedule_revision from public.tournaments where id = '$fixture_tournament_id')
);
commit;
SQL

published=$(run_psql -Atc "select pg_catalog.concat_ws('|', case when is_public then 't' else 'f' end, case when published_at is not null then 't' else 'f' end, (select pg_catalog.count(*)::text from public.push_outbox where tournament_id = '$fixture_tournament_id')) from public.tournaments where id = '$fixture_tournament_id'") \
  || fail 'cannot read the published fixture'
[[ "$published" == 't|t|0' ]] || fail "fixture is not published with an empty outbox: $published"

expected_revision=$(run_psql -Atc "select schedule_revision from public.tournaments where id = '$fixture_tournament_id'") \
  || fail 'cannot read the initial published revision'
[[ "$expected_revision" =~ ^[0-9]+$ ]] || fail 'invalid published revision'
expected_a_revision=$((expected_revision + 1))
expected_b_revision=$((expected_revision + 2))

run_psql >"$tmp_dir/adjust-session-a.out" 2>"$tmp_dir/adjust-session-a.err" <<SQL &
set application_name = '$session_a_tag';
begin;
do \$do\$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('$fixture_tournament_id', $lock_seed::bigint)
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
      select 1 from pg_catalog.pg_stat_activity as activity
      where activity.application_name = pg_catalog.current_setting('stm.race_waiter_tag', true)
        and activity.wait_event_type = 'Lock'
        and activity.wait_event = 'advisory'
    ) then
      return;
    end if;
    if pg_catalog.clock_timestamp() >= deadline then
      raise exception 'timed out waiting for session B to block on the tournament lock';
    end if;
    perform pg_catalog.pg_sleep(0.05);
  end loop;
end;
\$do\$;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
select pg_catalog.concat_ws('|', case when (response.result->>'ok')::boolean then 't' else 'f' end,
  coalesce(response.result->>'code',''), coalesce(response.result->>'revision',''))
from (select public.adjust_match_v1(
  '$fixture_tournament_id', '$fixture_division_id', '$fixture_match_id', $expected_revision,
  2, '${fixture_day}T10:30:00+08:00', true
) as result) as response;
commit;
SQL
session_a_pid=$!
wait_for_session_a_lock

# B expects A's revision: it reads the revision only after the lock, so it
# succeeds once A has committed and merges into A's open row.
run_psql >"$tmp_dir/adjust-session-b.out" 2>"$tmp_dir/adjust-session-b.err" <<SQL &
set application_name = '$session_b_tag';
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
select pg_catalog.concat_ws('|', case when (response.result->>'ok')::boolean then 't' else 'f' end,
  coalesce(response.result->>'code',''), coalesce(response.result->>'revision',''))
from (select public.adjust_match_v1(
  '$fixture_tournament_id', '$fixture_division_id', '$fixture_match_id', $expected_a_revision,
  3, '${fixture_day}T11:00:00+08:00', true
) as result) as response;
commit;
SQL
session_b_pid=$!

elapsed_tenths=0
while kill -0 "$session_a_pid" 2>/dev/null || kill -0 "$session_b_pid" 2>/dev/null; do
  sleep 0.1
  elapsed_tenths=$((elapsed_tenths + 1))
  (( elapsed_tenths < completion_timeout_tenths )) \
    || fail 'adjust-versus-adjust race did not complete within 60 seconds'
done

wait "$session_a_pid"
session_a_status=$?
session_a_reaped='1'
wait "$session_b_pid"
session_b_status=$?
session_b_reaped='1'
[[ "$session_a_status" == '0' ]] || fail "session A failed; inspect $tmp_dir/adjust-session-a.err"
[[ "$session_b_status" == '0' ]] || fail "session B failed; inspect $tmp_dir/adjust-session-b.err"

adjust_a_response=$(<"$tmp_dir/adjust-session-a.out")
adjust_b_response=$(<"$tmp_dir/adjust-session-b.out")
[[ "$adjust_a_response" == "t||$expected_a_revision" ]] \
  || fail "session A adjustment did not commit: $adjust_a_response"
[[ "$adjust_b_response" == "t||$expected_b_revision" ]] \
  || fail "session B adjustment did not commit after A: $adjust_b_response"

final_state=$(run_psql -Atc "select pg_catalog.concat_ws('|',
  (select pg_catalog.count(*)::text from public.push_outbox where tournament_id = '$fixture_tournament_id'),
  (select pg_catalog.count(*)::text from public.push_outbox where match_id = '$fixture_match_id' and kind = 'match_changed' and claimed_at is null and sent_at is null),
  (select o.prev_court_no::text from public.push_outbox as o where o.match_id = '$fixture_match_id' and o.kind = 'match_changed'),
  (select case when o.prev_scheduled_at = timestamptz '${fixture_day}T10:00:00+08:00' then 't' else 'f' end from public.push_outbox as o where o.match_id = '$fixture_match_id' and o.kind = 'match_changed'),
  (select case when o.not_before > pg_catalog.now() and o.not_before <= o.created_at + interval '10 minutes' and o.dispatch_posts = 0 then 't' else 'f' end from public.push_outbox as o where o.match_id = '$fixture_match_id' and o.kind = 'match_changed'),
  (select m.court_no::text from public.matches as m where m.id = '$fixture_match_id'),
  (select case when m.scheduled_at = timestamptz '${fixture_day}T11:00:00+08:00' then 't' else 'f' end from public.matches as m where m.id = '$fixture_match_id'),
  (select t.schedule_revision::text from public.tournaments as t where t.id = '$fixture_tournament_id'))") \
  || fail 'cannot verify the adjust-versus-adjust final state'
expected_state="1|1|1|t|t|3|t|$expected_b_revision"
[[ "$final_state" == "$expected_state" ]] \
  || fail "concurrent adjustments did not leave one open row with the earliest prev_*: $final_state (expected $expected_state)"

printf '%s\n' 'PASS: two concurrent adjust_match_v1 calls on one match committed in turn and left exactly one open match_changed row with the earliest prev_court_no/prev_scheduled_at'
