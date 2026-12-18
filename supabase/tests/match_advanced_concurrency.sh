#!/usr/bin/env bash
# push B P5b (M23) per-team daily limit race: two transactions move the SAME
# team into two DIFFERENT pending elimination matches of a published
# tournament at the same time, when that team already has 9 match_advanced
# rows today. Both sessions follow the order every slot-writing RPC uses
# (apply/override/revert/redraw/correct/persist_swiss): first
# private.lock_owned_tournament (the blocking tournament advisory lock), then
# the slot write that fires matches_enqueue_advanced_push. Session A holds the
# lock until session B is blocked on it, then writes match 1 and commits; B
# then writes match 2. Expected: both slot writes commit, the team has exactly
# 10 match_advanced rows today (the 10th on match 1) and match 2 has none.
#
# Commits on purpose (do NOT run through scripts/pgtap-rollback-run.sh). It
# touches only its own fixture: a fresh auth user and a tournament named
# "p5b-e2e concurrency <uuid>". The 9 earlier rows are already claimed and sent,
# so neither they nor the new row (not_before 2 minutes out) is POSTed. The
# cleanup deletes the tournament (push_outbox rows cascade) and the user.
# Run: bash supabase/tests/match_advanced_concurrency.sh

set -u -o pipefail

readonly db_container_name='supabase_db_Sports_Tournament_Management'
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
fixture_team_id=''
fixture_other_a_id=''
fixture_other_b_id=''
fixture_match0_id=''
fixture_match1_id=''
fixture_match2_id=''
fixture_name=''
fixture_started='0'
session_a_tag=''
session_b_tag=''
session_a_pid=''
session_b_pid=''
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
      leftover=$(run_psql -Atc "select
        (select pg_catalog.count(*) from public.tournaments where id = '$fixture_tournament_id') +
        (select pg_catalog.count(*) from public.push_outbox where tournament_id = '$fixture_tournament_id') +
        (select pg_catalog.count(*) from auth.users where id = '$fixture_user_id')" 2>/dev/null) || leftover='?'
      if [[ "$leftover" != '0' ]]; then
        printf 'CLEANUP: fixture rows left behind (%s) for tournament %s\n' "$leftover" "$fixture_tournament_id" >&2
        final_status=1
      fi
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

required=$(run_psql -Atc "select
  pg_catalog.to_regprocedure('private.enqueue_match_advanced_push_v1()') is not null
  and pg_catalog.to_regprocedure('private.lock_owned_tournament(uuid)') is not null
  and exists (select 1 from pg_catalog.pg_trigger where tgname = 'matches_enqueue_advanced_push')") \
  || fail 'cannot verify required local objects'
[[ "$required" == 't' ]] \
  || fail 'apply the migration chain through 20261028090000_match_advanced_push.sql (M23) before running this concurrency test'

fixture_ids=()
for _ in {1..10}; do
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
fixture_team_id="${fixture_ids[4]}"
fixture_other_a_id="${fixture_ids[5]}"
fixture_other_b_id="${fixture_ids[6]}"
fixture_match0_id="${fixture_ids[7]}"
fixture_match1_id="${fixture_ids[8]}"
fixture_match2_id="${fixture_ids[9]}"
fixture_name="p5b-e2e concurrency $fixture_user_id"
session_a_tag="match_advanced_limit_A_$fixture_user_id"
session_b_tag="match_advanced_limit_B_$fixture_user_id"

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/match-advanced.XXXXXX") \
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
  (select pg_catalog.count(*) from public.teams where id in ('$fixture_team_id', '$fixture_other_a_id', '$fixture_other_b_id')) +
  (select pg_catalog.count(*) from public.matches where id in ('$fixture_match0_id', '$fixture_match1_id', '$fixture_match2_id'));
SQL
)"
[[ "$existing_count" == '0' ]] || fail 'a generated fixture identifier already exists'
fixture_started='1'

# Fixture: team T (team_no 1) and two opponents. match 0 is a finished first
# round match; match 1 and match 2 are pending later-round matches with empty
# slots. The tournament is published directly (the publish RPC's schedule
# checks are not what this test is about), then T gets 9 sent rows today.
run_psql >"$tmp_dir/fixture.out" <<SQL || fail 'cannot create match-advanced race fixtures'
begin;
insert into auth.users (id, email) values ('$fixture_user_id', '$fixture_email');
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';

insert into public.tournaments (id, owner_id, name, public_slug)
values ('$fixture_tournament_id', '$fixture_user_id', '$fixture_name', '$fixture_tournament_id');
insert into public.divisions (id, tournament_id, name, division_order)
values ('$fixture_division_id', '$fixture_tournament_id', 'Open', 1);
insert into public.stages (
  id, tournament_id, division_id, stage_order, name, format, config
) values (
  '$fixture_stage_id', '$fixture_tournament_id', '$fixture_division_id', 1,
  'Knockout', 'single_elim',
  '{"format":"single_elim","placementScope":2,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
);
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('$fixture_team_id', '$fixture_tournament_id', '$fixture_division_id', 'T', 1),
  ('$fixture_other_a_id', '$fixture_tournament_id', '$fixture_division_id', 'A', 2),
  ('$fixture_other_b_id', '$fixture_tournament_id', '$fixture_division_id', 'B', 3);
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, round_no,
  team_a_id, team_b_id, court_no, scheduled_at, exact_time, conditional, status
) values
  ('$fixture_match0_id', '$fixture_tournament_id', '$fixture_division_id', '$fixture_stage_id',
   'se:r1:m1', 1, '$fixture_team_id', '$fixture_other_a_id', 1, '${fixture_day}T09:00:00+08:00', true, false, 'pending'),
  ('$fixture_match1_id', '$fixture_tournament_id', '$fixture_division_id', '$fixture_stage_id',
   'se:r2:m1', 2, null, null, 1, '${fixture_day}T10:00:00+08:00', true, false, 'pending'),
  ('$fixture_match2_id', '$fixture_tournament_id', '$fixture_division_id', '$fixture_stage_id',
   'se:r2:m2', 2, null, null, 2, '${fixture_day}T10:00:00+08:00', true, false, 'pending');
commit;

begin;
set local session_replication_role = replica;
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = '$fixture_tournament_id';
commit;

insert into public.push_outbox (kind, tournament_id, match_id, team_id, not_before, claimed_at, sent_at)
select 'match_advanced', '$fixture_tournament_id', '$fixture_match0_id', '$fixture_team_id',
  pg_catalog.now(), pg_catalog.now(), pg_catalog.now()
from pg_catalog.generate_series(1, 9);
SQL

initial=$(run_psql -Atc "select pg_catalog.concat_ws('|',
  (select case when is_public and published_at is not null then 't' else 'f' end from public.tournaments where id = '$fixture_tournament_id'),
  (select pg_catalog.count(*)::text from public.push_outbox where tournament_id = '$fixture_tournament_id' and team_id = '$fixture_team_id' and kind = 'match_advanced'),
  (select pg_catalog.count(*)::text from public.push_outbox where tournament_id = '$fixture_tournament_id'))") \
  || fail 'cannot read the initial fixture state'
[[ "$initial" == 't|9|9' ]] || fail "fixture is not published with exactly 9 earlier rows: $initial"

# Session A: lock first (blocking, as lock_owned_tournament), wait until B is
# blocked on the same lock, then move T into match 1.
run_psql >"$tmp_dir/session-a.out" 2>"$tmp_dir/session-a.err" <<SQL &
set application_name = '$session_a_tag';
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
select case when private.lock_owned_tournament('$fixture_tournament_id') then 'locked' else 'denied' end;
set local stm.race_waiter_tag = '$session_b_tag';
do \$do\$
declare
  deadline timestamptz := pg_catalog.clock_timestamp() + interval '$waiter_timeout_seconds seconds';
begin
  loop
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
update public.matches set team_a_id = '$fixture_team_id', team_b_id = '$fixture_other_b_id'
where id = '$fixture_match1_id';
select pg_catalog.count(*)::text from public.push_outbox
where match_id = '$fixture_match1_id' and team_id = '$fixture_team_id' and kind = 'match_advanced';
commit;
SQL
session_a_pid=$!

lock_seen=''
for _ in {1..80}; do
  lock_seen=$(run_psql -Atc "select exists (
    select 1 from pg_catalog.pg_locks as lock_row
    join pg_catalog.pg_stat_activity as activity on activity.pid = lock_row.pid
    where activity.application_name = '$session_a_tag'
      and lock_row.locktype = 'advisory' and lock_row.granted)") || fail 'cannot observe the session A advisory lock'
  [[ "$lock_seen" == 't' ]] && break
  sleep 0.1
done
[[ "$lock_seen" == 't' ]] || fail 'session A did not acquire the tournament advisory lock'

# Session B: the same order; it blocks on the lock until A commits, then moves
# T into match 2. Its trigger sees A's committed row (10) and enqueues nothing.
run_psql >"$tmp_dir/session-b.out" 2>"$tmp_dir/session-b.err" <<SQL &
set application_name = '$session_b_tag';
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
select case when private.lock_owned_tournament('$fixture_tournament_id') then 'locked' else 'denied' end;
update public.matches set team_a_id = '$fixture_team_id', team_b_id = '$fixture_other_a_id'
where id = '$fixture_match2_id';
select pg_catalog.count(*)::text from public.push_outbox
where match_id = '$fixture_match2_id' and team_id = '$fixture_team_id' and kind = 'match_advanced';
commit;
SQL
session_b_pid=$!

elapsed_tenths=0
while kill -0 "$session_a_pid" 2>/dev/null || kill -0 "$session_b_pid" 2>/dev/null; do
  sleep 0.1
  elapsed_tenths=$((elapsed_tenths + 1))
  (( elapsed_tenths < completion_timeout_tenths )) \
    || fail 'limit race did not complete within 60 seconds'
done

wait "$session_a_pid"
session_a_status=$?
wait "$session_b_pid"
session_b_status=$?
[[ "$session_a_status" == '0' ]] || fail "session A failed: $(cat "$tmp_dir/session-a.err")"
[[ "$session_b_status" == '0' ]] || fail "session B failed: $(cat "$tmp_dir/session-b.err")"

session_a_result=$(tr '\n' ' ' <"$tmp_dir/session-a.out")
session_b_result=$(tr '\n' ' ' <"$tmp_dir/session-b.out")
[[ "$session_a_result" == 'locked 1 ' ]] || fail "session A did not enqueue the 10th row: $session_a_result"
[[ "$session_b_result" == 'locked 0 ' ]] || fail "session B enqueued past the limit: $session_b_result"

final_state=$(run_psql -Atc "select pg_catalog.concat_ws('|',
  (select pg_catalog.count(*)::text from public.push_outbox where tournament_id = '$fixture_tournament_id' and team_id = '$fixture_team_id' and kind = 'match_advanced'),
  (select pg_catalog.count(*)::text from public.push_outbox where match_id = '$fixture_match1_id' and kind = 'match_advanced' and claimed_at is null and sent_at is null),
  (select pg_catalog.count(*)::text from public.push_outbox where match_id = '$fixture_match2_id'),
  (select pg_catalog.count(*)::text from public.push_outbox where tournament_id = '$fixture_tournament_id'),
  (select case when m.team_a_id = '$fixture_team_id' and m.team_b_id = '$fixture_other_b_id' then 't' else 'f' end from public.matches as m where m.id = '$fixture_match1_id'),
  (select case when m.team_a_id = '$fixture_team_id' and m.team_b_id = '$fixture_other_a_id' then 't' else 'f' end from public.matches as m where m.id = '$fixture_match2_id'))") \
  || fail 'cannot verify the limit race final state'
# T: 10 rows; match 1: T and B open (2); match 2: only A's row (A is newly
# entered and under its own limit; T is over its limit) -> 1; total 9+2+1.
expected_state='10|2|1|12|t|t'
[[ "$final_state" == "$expected_state" ]] \
  || fail "concurrent slot writes broke the per-team limit: $final_state (expected $expected_state)"

printf '%s\n' 'PASS: two concurrent lock-first slot writes moving one team (9 rows today) into two matches left exactly 10 rows for that team; the 11th was not enqueued and both slot writes committed'
