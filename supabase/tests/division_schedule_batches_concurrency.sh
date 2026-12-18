#!/usr/bin/env bash
# Concurrency check for persist_division_schedules_v1 (M6, plan §8.2).
#
# COMMITS fixture data to the shared local database (and deletes it at the
# end), so it needs M6 applied persistently and the owner's consent. It is
# NOT a pgTAP rollback test; never pass it to scripts/pgtap-rollback-run.sh.
#
# Each case starts two sessions with the same expected revision. Session 1
# takes the tournament lock and holds its transaction open for 3 seconds;
# session 2 must wait on that advisory lock, then get stale_revision. Cases:
#   1. new RPC writes division A  vs  new RPC writes division B
#   2. replace_division_resources(A)  vs  new RPC writes A   (both orders)
#   3. new RPC writes A  vs  old persist_tournament_schedule  (both orders)
# Each case: exactly one success, revision advanced once, the winner's rows
# only, unique match numbers, no deadlock, both sessions finish in time.

set -u -o pipefail

readonly db_container_name='supabase_db_Sports_Tournament_Management'
readonly waiter_timeout_tenths=300
readonly completion_timeout_tenths=600

docker_bin=''
db_container=''
tmp_dir=''
fixture_started='0'
fixture_user_id=''
fixture_tournament_id=''
division_a_id=''
division_b_id=''
stage_a_id=''
stage_b_id=''
team_a1_id=''
team_a2_id=''
team_a3_id=''
team_a4_id=''
team_b1_id=''
team_b2_id=''
team_b3_id=''
team_b4_id=''
court_one_id=''
court_two_id=''
event_day_id=''
session_tag_prefix=''
session_one_pid=''
session_two_pid=''
session_one_reaped='1'
session_two_reaped='1'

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

  if [[ -n "$session_one_pid" && "$session_one_reaped" == '0' ]]; then
    kill "$session_one_pid" 2>/dev/null || true
    wait "$session_one_pid" 2>/dev/null || true
  fi
  if [[ -n "$session_two_pid" && "$session_two_reaped" == '0' ]]; then
    kill "$session_two_pid" 2>/dev/null || true
    wait "$session_two_pid" 2>/dev/null || true
  fi
  if [[ -n "$db_container" ]]; then
    run_psql >/dev/null 2>&1 <<SQL || true
select pg_catalog.pg_terminate_backend(activity.pid)
from pg_catalog.pg_stat_activity as activity
where activity.application_name like '${session_tag_prefix}%'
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
  and name = 'Division batches concurrency $fixture_user_id'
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

m6_present="$(run_psql -c "select pg_catalog.to_regprocedure('public.persist_division_schedules_v1(uuid,bigint,jsonb)') is not null")" \
  || fail 'cannot inspect the catalog'
[[ "$m6_present" == 't' ]] || fail 'M6 (persist_division_schedules_v1) is not applied to the local database'

fixture_user_id="$(new_uuid)" || fail 'uuidgen or python3 is required'
for name in fixture_tournament_id division_a_id division_b_id stage_a_id stage_b_id \
  team_a1_id team_a2_id team_a3_id team_a4_id team_b1_id team_b2_id team_b3_id team_b4_id \
  court_one_id court_two_id event_day_id; do
  value="$(new_uuid)" || fail "cannot generate $name"
  printf -v "$name" '%s' "$value"
done
# application_name is truncated to 63 bytes; keep "<prefix>_<case>_<n>" well under it
# or the pg_stat_activity lookups below never match.
session_tag_prefix="dsb_${fixture_tournament_id:0:8}"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/division-batches-concurrency.XXXXXX")" \
  || fail 'cannot create temporary directory'

existing_count="$(run_psql <<SQL
select
  (select pg_catalog.count(*) from auth.users where id = '$fixture_user_id' or email = '$fixture_user_id@example.test') +
  (select pg_catalog.count(*) from public.tournaments where id = '$fixture_tournament_id' or public_slug = '$fixture_tournament_id') +
  (select pg_catalog.count(*) from public.divisions where id in ('$division_a_id', '$division_b_id')) +
  (select pg_catalog.count(*) from public.stages where id in ('$stage_a_id', '$stage_b_id'));
SQL
)" || fail 'cannot check generated fixture ids'
[[ "$existing_count" == '0' ]] || fail 'a generated fixture identifier already exists'
fixture_started='1'

run_psql >"$tmp_dir/fixture.out" 2>"$tmp_dir/fixture.err" <<SQL || fail "cannot create fixture; see $tmp_dir/fixture.err"
begin;
insert into auth.users (id, email) values ('$fixture_user_id', '$fixture_user_id@example.test');
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
insert into public.tournaments (id, owner_id, name, public_slug)
values ('$fixture_tournament_id', '$fixture_user_id', 'Division batches concurrency $fixture_user_id', '$fixture_tournament_id');
insert into public.divisions (id, tournament_id, name, division_order) values
  ('$division_a_id', '$fixture_tournament_id', 'A', 1),
  ('$division_b_id', '$fixture_tournament_id', 'B', 2);
insert into public.courts (id, tournament_id, court_no) values
  ('$court_one_id', '$fixture_tournament_id', 1),
  ('$court_two_id', '$fixture_tournament_id', 2);
insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute)
values ('$event_day_id', '$fixture_tournament_id', '2026-10-10', 1, 480, 1200);
insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  ('$fixture_tournament_id', '$division_a_id', '$court_one_id', 1),
  ('$fixture_tournament_id', '$division_a_id', '$court_two_id', 2),
  ('$fixture_tournament_id', '$division_b_id', '$court_one_id', 1),
  ('$fixture_tournament_id', '$division_b_id', '$court_two_id', 2);
insert into public.division_days (tournament_id, division_id, event_day_id) values
  ('$fixture_tournament_id', '$division_a_id', '$event_day_id'),
  ('$fixture_tournament_id', '$division_b_id', '$event_day_id');
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('$team_a1_id', '$fixture_tournament_id', '$division_a_id', 'A1', 1),
  ('$team_a2_id', '$fixture_tournament_id', '$division_a_id', 'A2', 2),
  ('$team_a3_id', '$fixture_tournament_id', '$division_a_id', 'A3', 3),
  ('$team_a4_id', '$fixture_tournament_id', '$division_a_id', 'A4', 4),
  ('$team_b1_id', '$fixture_tournament_id', '$division_b_id', 'B1', 1),
  ('$team_b2_id', '$fixture_tournament_id', '$division_b_id', 'B2', 2),
  ('$team_b3_id', '$fixture_tournament_id', '$division_b_id', 'B3', 3),
  ('$team_b4_id', '$fixture_tournament_id', '$division_b_id', 'B4', 4);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('$stage_a_id', '$fixture_tournament_id', '$division_a_id', 1, 'A round robin', 'round_robin',
   '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$stage_b_id', '$fixture_tournament_id', '$division_b_id', 1, 'B round robin', 'round_robin',
   '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
commit;
SQL

# Matches of one stage on courts 1 and 2 at one time, numbered from $5.
stage_matches_json() {
  local team1="$1" team2="$2" team3="$3" team4="$4" first_no="$5" at="$6"
  printf '[{"match_key":"rr:g1:r1:m1","round_no":1,"group_no":1,"team_a_id":"%s","team_b_id":"%s","court_no":1,"scheduled_at":"%s","exact_time":true,"conditional":false,"match_no":%d},{"match_key":"rr:g1:r1:m2","round_no":1,"group_no":1,"team_a_id":"%s","team_b_id":"%s","court_no":2,"scheduled_at":"%s","exact_time":true,"conditional":false,"match_no":%d}]' \
    "$team1" "$team2" "$at" "$first_no" "$team3" "$team4" "$at" "$((first_no + 1))"
}
stage_json() {
  printf '{"stage_id":"%s","matches":%s,"replace_entries":false,"entries":[]}' "$1" "$2"
}

# The tournament has no matches whenever a payload below is used, so the
# new RPC's renumber list is empty.
payload_new_a="{\"version\":1,\"division_ids\":[\"$division_a_id\"],\"stages\":[$(stage_json "$stage_a_id" "$(stage_matches_json "$team_a1_id" "$team_a2_id" "$team_a3_id" "$team_a4_id" 1 '2026-10-10T09:00:00+08:00')")],\"renumber\":[]}"
payload_new_b="{\"version\":1,\"division_ids\":[\"$division_b_id\"],\"stages\":[$(stage_json "$stage_b_id" "$(stage_matches_json "$team_b1_id" "$team_b2_id" "$team_b3_id" "$team_b4_id" 1 '2026-10-10T10:00:00+08:00')")],\"renumber\":[]}"
payload_old_all="{\"version\":1,\"stages\":[$(stage_json "$stage_a_id" "$(stage_matches_json "$team_a1_id" "$team_a2_id" "$team_a3_id" "$team_a4_id" 1 '2026-10-10T09:00:00+08:00')"),$(stage_json "$stage_b_id" "$(stage_matches_json "$team_b1_id" "$team_b2_id" "$team_b3_id" "$team_b4_id" 3 '2026-10-10T10:00:00+08:00')")]}"

# SQL expressions returning the RPC's jsonb response, for a given revision.
call_new_a() { printf "public.persist_division_schedules_v1('%s', %s, '%s'::jsonb)" "$fixture_tournament_id" "$1" "$payload_new_a"; }
call_new_b() { printf "public.persist_division_schedules_v1('%s', %s, '%s'::jsonb)" "$fixture_tournament_id" "$1" "$payload_new_b"; }
call_old_all() { printf "public.persist_tournament_schedule('%s', %s, '%s'::jsonb)" "$fixture_tournament_id" "$1" "$payload_old_all"; }
call_replace_a() {
  printf "public.replace_division_resources('%s', '%s', %s, array['%s', '%s']::uuid[], '[{\"event_day_id\":\"%s\",\"start_minute\":null,\"end_minute\":null}]'::jsonb)" \
    "$fixture_tournament_id" "$division_a_id" "$1" "$court_one_id" "$court_two_id" "$event_day_id"
}

reset_matches() {
  run_psql >/dev/null 2>"$tmp_dir/reset.err" <<SQL || fail "cannot reset fixture matches; see $tmp_dir/reset.err"
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
delete from public.matches where tournament_id = '$fixture_tournament_id';
commit;
SQL
}

current_revision() {
  local revision
  revision="$(run_psql -c "select schedule_revision from public.tournaments where id = '$fixture_tournament_id'")" \
    || fail 'cannot read revision'
  [[ "$revision" =~ ^[0-9]+$ ]] || fail "revision is invalid: $revision"
  printf '%s' "$revision"
}

# run_pair <case> <session-1 call SQL> <session-2 call SQL>
# Prints nothing; leaves "<ok>|<code>|<revision>" in $tmp_dir/<case>-{1,2}.out.
run_pair() {
  local case_name="$1" call_one="$2" call_two="$3"
  local tag_one="${session_tag_prefix}_${case_name}_1"
  local tag_two="${session_tag_prefix}_${case_name}_2"
  local lock_seen='' waiter_seen='' elapsed_tenths=0 attempt

  run_psql >"$tmp_dir/$case_name-1.out" 2>"$tmp_dir/$case_name-1.err" <<SQL &
set application_name = '$tag_one';
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''))
from (select $call_one as result) as response;
do \$do\$
begin
  perform pg_catalog.pg_sleep(3);
end;
\$do\$;
commit;
SQL
  session_one_pid=$!
  session_one_reaped='0'

  for _ in {1..100}; do
    lock_seen="$(run_psql -c "select exists (
      select 1 from pg_catalog.pg_locks as lock_row
      join pg_catalog.pg_stat_activity as activity on activity.pid = lock_row.pid
      where activity.application_name = '$tag_one'
        and lock_row.locktype = 'advisory' and lock_row.granted
    )")" || fail "$case_name: cannot inspect session 1 lock"
    [[ "$lock_seen" == 't' ]] && break
    sleep 0.1
  done
  [[ "$lock_seen" == 't' ]] || fail "$case_name: session 1 did not acquire the tournament lock"

  run_psql >"$tmp_dir/$case_name-2.out" 2>"$tmp_dir/$case_name-2.err" <<SQL &
set application_name = '$tag_two';
begin;
set local request.jwt.claim.sub = '$fixture_user_id';
set local request.jwt.claims = '{"sub":"$fixture_user_id","role":"authenticated"}';
set local private.schedule_revision_markers = '';
set local role authenticated;
select pg_catalog.concat_ws('|', result->>'ok', coalesce(result->>'code',''), coalesce(result->>'revision',''))
from (select $call_two as result) as response;
commit;
SQL
  session_two_pid=$!
  session_two_reaped='0'

  for ((attempt=0; attempt<waiter_timeout_tenths; attempt++)); do
    waiter_seen="$(run_psql -c "select exists (
      select 1 from pg_catalog.pg_stat_activity as activity
      where activity.application_name = '$tag_two'
        and activity.wait_event_type = 'Lock' and activity.wait_event = 'advisory'
    )")" || fail "$case_name: cannot inspect session 2 lock wait"
    [[ "$waiter_seen" == 't' ]] && break
    sleep 0.1
  done
  [[ "$waiter_seen" == 't' ]] || fail "$case_name: session 2 did not wait for the tournament lock"

  while kill -0 "$session_one_pid" 2>/dev/null || kill -0 "$session_two_pid" 2>/dev/null; do
    sleep 0.1
    elapsed_tenths=$((elapsed_tenths + 1))
    (( elapsed_tenths < completion_timeout_tenths )) || fail "$case_name: sessions timed out"
  done
  wait "$session_one_pid" || fail "$case_name: session 1 failed; see $tmp_dir/$case_name-1.err"
  session_one_reaped='1'
  wait "$session_two_pid" || fail "$case_name: session 2 failed; see $tmp_dir/$case_name-2.err"
  session_two_reaped='1'

  if grep -qi 'deadlock' "$tmp_dir/$case_name-1.err" "$tmp_dir/$case_name-2.err"; then
    fail "$case_name: deadlock reported"
  fi
  [[ -s "$tmp_dir/$case_name-1.out" && -s "$tmp_dir/$case_name-2.out" ]] \
    || fail "$case_name: an RPC response is missing"
}

# expect_one_winner <case> <expected next revision>
expect_one_winner() {
  local case_name="$1" next_revision="$2"
  local one_ok one_code one_revision two_ok two_code two_revision
  IFS='|' read -r one_ok one_code one_revision <"$tmp_dir/$case_name-1.out"
  IFS='|' read -r two_ok two_code two_revision <"$tmp_dir/$case_name-2.out"
  [[ "$one_ok" == 'true' && "$one_revision" == "$next_revision" ]] \
    || fail "$case_name: session 1 did not commit once: $one_ok|$one_code|$one_revision"
  [[ "$two_ok" == 'false' && "$two_code" == 'stale_revision' ]] \
    || fail "$case_name: session 2 was not stale: $two_ok|$two_code|$two_revision"
}

# verify_state <case> <expected revision> <A matches> <B matches>
verify_state() {
  local case_name="$1" revision="$2" a_count="$3" b_count="$4" verdict
  verdict="$(run_psql <<SQL
select case when
  (select schedule_revision = $revision from public.tournaments where id = '$fixture_tournament_id')
  and (select pg_catalog.count(*) = $a_count from public.matches where division_id = '$division_a_id')
  and (select pg_catalog.count(*) = $b_count from public.matches where division_id = '$division_b_id')
  and (select pg_catalog.count(*) = pg_catalog.count(distinct match_no)
       from public.matches where tournament_id = '$fixture_tournament_id')
  and (select coalesce(pg_catalog.array_agg(match_no order by match_no), '{}')
         = coalesce((select pg_catalog.array_agg(series.value)
                     from pg_catalog.generate_series(1, $a_count + $b_count) as series(value)), '{}')
       from public.matches where tournament_id = '$fixture_tournament_id')
then 'OK' else 'FAILED' end;
SQL
)" || fail "$case_name: cannot verify final state"
  [[ "$verdict" == 'OK' ]] \
    || fail "$case_name: final state is wrong (revision, rows of the loser, or match numbers)"
}

# 1. Different divisions: the second writer is stale, B stays empty.
reset_matches
revision="$(current_revision)"
run_pair 'new_a_vs_new_b' "$(call_new_a "$revision")" "$(call_new_b "$revision")"
expect_one_winner 'new_a_vs_new_b' "$((revision + 1))"
verify_state 'new_a_vs_new_b' "$((revision + 1))" 2 0
printf 'PASS: new RPC on A and new RPC on B: one commit, the other stale_revision\n'

# 2a. replace_division_resources(A) first: it clears A (nothing yet); the
#     schedule write is stale and A stays empty.
reset_matches
revision="$(current_revision)"
run_pair 'replace_a_vs_new_a' "$(call_replace_a "$revision")" "$(call_new_a "$revision")"
expect_one_winner 'replace_a_vs_new_a' "$((revision + 1))"
verify_state 'replace_a_vs_new_a' "$((revision + 1))" 0 0
printf 'PASS: replace_division_resources(A) then new RPC on A: one commit, the other stale_revision\n'

# 2b. The schedule write first: the resource edit is stale and A keeps its rows.
reset_matches
revision="$(current_revision)"
run_pair 'new_a_vs_replace_a' "$(call_new_a "$revision")" "$(call_replace_a "$revision")"
expect_one_winner 'new_a_vs_replace_a' "$((revision + 1))"
verify_state 'new_a_vs_replace_a' "$((revision + 1))" 2 0
printf 'PASS: new RPC on A then replace_division_resources(A): one commit, the other stale_revision\n'

# 3a. New RPC first, old whole-tournament write stale.
reset_matches
revision="$(current_revision)"
run_pair 'new_a_vs_old_all' "$(call_new_a "$revision")" "$(call_old_all "$revision")"
expect_one_winner 'new_a_vs_old_all' "$((revision + 1))"
verify_state 'new_a_vs_old_all' "$((revision + 1))" 2 0
printf 'PASS: new RPC on A then persist_tournament_schedule: one commit, the other stale_revision\n'

# 3b. Old whole-tournament write first, new RPC stale.
reset_matches
revision="$(current_revision)"
run_pair 'old_all_vs_new_a' "$(call_old_all "$revision")" "$(call_new_a "$revision")"
expect_one_winner 'old_all_vs_new_a' "$((revision + 1))"
verify_state 'old_all_vs_new_a' "$((revision + 1))" 2 2
printf 'PASS: persist_tournament_schedule then new RPC on A: one commit, the other stale_revision\n'

printf 'PASS: division schedule batches serialize on the tournament lock with no deadlock\n'
