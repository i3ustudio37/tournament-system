#!/usr/bin/env bash

set -u -o pipefail

readonly db_container_name='supabase_db_Sports_Tournament_Management'
readonly waiter_attempts=100

docker_bin=''
db_container=''
tmp_dir=''
fixture_started='0'
fixture_user_id=''
fixture_email=''
fixture_tournament_id=''
fixture_division_id=''
fixture_stage_id=''
session_a_tag=''
session_b_tag=''
session_a_pid=''
session_b_pid=''

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
new_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr '[:upper:]' '[:lower:]'
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import uuid; print(uuid.uuid4())'
  else return 1; fi
}
run_psql() {
  "$docker_bin" exec -i "$db_container" \
    psql -X -qAt -v ON_ERROR_STOP=1 --no-password -U postgres -d postgres "$@"
}
cleanup() {
  local original_status=$?
  local final_status=$original_status
  trap - EXIT INT TERM HUP
  for pid in "$session_a_pid" "$session_b_pid"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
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
select pg_catalog.set_config('request.jwt.claim.sub', '$fixture_user_id', true);
select pg_catalog.set_config('request.jwt.claims', '{"sub":"$fixture_user_id","role":"authenticated"}', true);
select pg_catalog.set_config('private.schedule_revision_markers', '', true);
-- Delete the unpublished tournament and let FK cascades remove stages,
-- matches, entries, draws and audits. Deleting stages directly is refused by
-- the S9a guard while a draw snapshot exists.
delete from public.tournaments where id = '$fixture_tournament_id' and owner_id = '$fixture_user_id';
delete from auth.users where id = '$fixture_user_id' and email = '$fixture_email';
commit;
SQL
    fi
  fi
  [[ -z "$tmp_dir" ]] || rm -rf -- "$tmp_dir"
  if (( original_status == 0 && final_status != 0 )); then exit "$final_status"; fi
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
  pg_catalog.to_regprocedure('public.persist_tournament_schedule(uuid,bigint,jsonb)') is not null
  and pg_catalog.to_regprocedure('public.redraw_stage_v1(uuid,uuid,bigint,text,jsonb)') is not null") \
  || fail 'cannot verify required local RPCs'
[[ "$required_rpcs" == 't' ]] || fail 'apply migrations through 20260926110000_draw_snapshots.sql first'

fixture_ids=()
for _ in {1..4}; do fixture_ids+=("$(new_uuid)") || fail 'uuidgen or python3 is required'; done
uuid_pattern='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
for fixture_id in "${fixture_ids[@]}"; do [[ "$fixture_id" =~ $uuid_pattern ]] || fail 'invalid UUID'; done
fixture_user_id="${fixture_ids[0]}"
fixture_email="$fixture_user_id@example.test"
fixture_tournament_id="${fixture_ids[1]}"
fixture_division_id="${fixture_ids[2]}"
fixture_stage_id="${fixture_ids[3]}"
session_a_tag="draw_redraw_A_$fixture_user_id"
session_b_tag="draw_persist_B_$fixture_user_id"
tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/draw-snapshots.XXXXXX") || fail 'cannot create temporary directory'

existing_count=$(run_psql -Atc "select
  (select pg_catalog.count(*) from auth.users where id = '$fixture_user_id' or email = '$fixture_email') +
  (select pg_catalog.count(*) from public.tournaments where id = '$fixture_tournament_id' or public_slug = '$fixture_tournament_id') +
  (select pg_catalog.count(*) from public.divisions where id = '$fixture_division_id') +
  (select pg_catalog.count(*) from public.stages where id = '$fixture_stage_id')") || fail 'cannot preflight fixture IDs'
[[ "$existing_count" == '0' ]] || fail 'generated fixture ID already exists'
fixture_started='1'
run_psql >/dev/null <<SQL || fail 'cannot create isolated fixture'
begin;
insert into auth.users (id, email) values ('$fixture_user_id', '$fixture_email');
insert into public.tournaments (id, owner_id, name, public_slug)
values ('$fixture_tournament_id', '$fixture_user_id', 'Draw concurrency', '$fixture_tournament_id');
insert into public.divisions (id, tournament_id, name, division_order)
values ('$fixture_division_id', '$fixture_tournament_id', 'Main', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
values ('$fixture_stage_id', '$fixture_tournament_id', '$fixture_division_id', 1, 'Groups', 'round_robin',
  '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.teams (tournament_id, division_id, name, team_no) values
  ('$fixture_tournament_id', '$fixture_division_id', 'A', 1),
  ('$fixture_tournament_id', '$fixture_division_id', 'B', 2),
  ('$fixture_tournament_id', '$fixture_division_id', 'C', 3),
  ('$fixture_tournament_id', '$fixture_division_id', 'D', 4);
commit;
SQL

make_payload_sql() {
  cat <<SQL
with team_rows as (
  select team.id, pg_catalog.row_number() over (order by team.id)::integer as seed_no
  from public.teams as team
  where team.tournament_id = '$fixture_tournament_id' and team.division_id = '$fixture_division_id'
), ids as (
  select pg_catalog.array_agg(team_rows.id order by team_rows.id) as ordered_ids from team_rows
)
select pg_catalog.jsonb_build_object('version', 1, 'stages', pg_catalog.jsonb_build_array(
  pg_catalog.jsonb_build_object(
    'stage_id', '$fixture_stage_id', 'matches', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'match_key', 'rr:g1:r1:m1', 'round_no', 1, 'group_no', 1,
        'team_a_id', (select id from team_rows where seed_no = 1),
        'team_b_id', (select id from team_rows where seed_no = 2),
        'court_no', null, 'scheduled_at', null, 'exact_time', false,
        'conditional', false, 'match_no', null
      ),
      pg_catalog.jsonb_build_object(
        'match_key', 'rr:g1:r1:m2', 'round_no', 1, 'group_no', 1,
        'team_a_id', (select id from team_rows where seed_no = 3),
        'team_b_id', (select id from team_rows where seed_no = 4),
        'court_no', null, 'scheduled_at', null, 'exact_time', false,
        'conditional', false, 'match_no', null
      )
    ),
    'replace_entries', true,
    'entries', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'team_id', team_rows.id, 'group_no', 1, 'seed_in_stage', team_rows.seed_no
    ) order by team_rows.id) from team_rows),
    'draw_snapshot', pg_catalog.jsonb_build_object(
      'version', 1, 'kind', 'groups', 'method', 'random', 'sameUnit', 'separate',
      'groupCount', 1, 'inputTeamIds', pg_catalog.to_jsonb(ids.ordered_ids),
      'groups', pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(ids.ordered_ids))
    )
  )
)) from ids
SQL
}
payload_sql=$(make_payload_sql)

initial_response=$(run_psql <<SQL
begin;
do \$do\$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '$fixture_user_id', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"sub":"$fixture_user_id","role":"authenticated"}', true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end
\$do\$;
set local role authenticated;
select (result ->> 'ok') || '|' || (result ->> 'revision')
from (select public.persist_tournament_schedule(
  '$fixture_tournament_id',
  (select schedule_revision from public.tournaments where id = '$fixture_tournament_id'),
  ($payload_sql)
) as result) as response;
commit;
SQL
) || fail 'initial schedule persistence failed'
initial_ok="${initial_response%%|*}"
initial_revision="${initial_response#*|}"
[[ "$initial_ok" == 'true' && "$initial_revision" =~ ^[0-9]+$ ]] || fail "unexpected initial response: $initial_response"
expected_next_revision=$((initial_revision + 1))

wait_for_redraw_lock() {
  local seen=''
  for _ in {1..80}; do
    seen=$(run_psql <<SQL
DO \$do\$
begin
  perform pg_catalog.pg_stat_clear_snapshot();
end
\$do\$;
select case when exists (
      select 1 from pg_catalog.pg_locks as lock_row
      join pg_catalog.pg_stat_activity as activity on activity.pid = lock_row.pid
      where activity.application_name = '$session_a_tag' and lock_row.locktype = 'advisory' and lock_row.granted
    ) then 't' else 'f' end;
SQL
    ) || fail 'cannot inspect redraw advisory lock'
    [[ "$seen" == 't' ]] && return 0
    sleep 0.1
  done
  fail 'session A did not acquire the tournament lock'
}
wait_for_persist_waiter() {
  local seen=''
  seen=$(run_psql <<SQL
DO \$do\$
declare waiting boolean := 'f'::boolean;
begin
  for attempt in 1..$waiter_attempts loop
    perform pg_catalog.pg_stat_clear_snapshot();
    select exists (
      select 1 from pg_catalog.pg_stat_activity as activity
      where activity.application_name = '$session_b_tag'
        and activity.wait_event_type = 'Lock' and activity.wait_event = 'advisory'
    ) into waiting;
    exit when waiting;
    perform pg_catalog.pg_sleep(0.1);
  end loop;
  if not waiting then raise exception 'session B did not wait on session A'; end if;
end
\$do\$;
DO \$do\$
begin
  perform pg_catalog.pg_stat_clear_snapshot();
end
\$do\$;
select case when exists (
  select 1 from pg_catalog.pg_stat_activity as activity
  where activity.application_name = '$session_b_tag'
    and activity.wait_event_type = 'Lock' and activity.wait_event = 'advisory'
) then 't' else 'f' end;
SQL
) || fail 'cannot observe session B waiting on the tournament lock'
  [[ "$seen" == 't' ]] || fail 'session B did not wait on the tournament lock'
}

(
  run_psql >"$tmp_dir/redraw.out" <<SQL
begin;
DO \$do\$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '$fixture_user_id', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"sub":"$fixture_user_id","role":"authenticated"}', true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('application_name', '$session_a_tag', true);
end
\$do\$;
set local role authenticated;
select (result ->> 'code') || '|' || (result ->> 'revision')
from (select public.redraw_stage_v1(
  '$fixture_tournament_id', '$fixture_stage_id', $initial_revision,
  'concurrency redraw', ($payload_sql) -> 'stages' -> 0 -> 'draw_snapshot'
) as result) as response;
select pg_catalog.pg_sleep(3);
commit;
SQL
) &
session_a_pid=$!
wait_for_redraw_lock

(
  run_psql >"$tmp_dir/persist.out" <<SQL
begin;
DO \$do\$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '$fixture_user_id', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"sub":"$fixture_user_id","role":"authenticated"}', true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('application_name', '$session_b_tag', true);
end
\$do\$;
set local role authenticated;
select (result ->> 'code') || '|' || coalesce(result ->> 'revision', '')
from (select public.persist_tournament_schedule('$fixture_tournament_id', $initial_revision, ($payload_sql)) as result) as response;
commit;
SQL
) &
session_b_pid=$!
wait_for_persist_waiter

wait "$session_a_pid" || fail 'redraw session failed'
session_a_pid=''
wait "$session_b_pid" || fail 'schedule persistence session failed'
session_b_pid=''
redraw_response=$(awk 'NF { last = $0 } END { print last }' "$tmp_dir/redraw.out")
persist_response=$(awk 'NF { last = $0 } END { print last }' "$tmp_dir/persist.out")
[[ "$redraw_response" == "redrawn|$expected_next_revision" ]] || fail "redraw did not commit once: $redraw_response"
[[ "$persist_response" == 'stale_revision|' ]] || fail "schedule generation did not lose by CAS: $persist_response"

final_state=$(run_psql -Atc "select pg_catalog.concat_ws('|',
  tournament.schedule_revision::text,
  (select max(draw.version)::text from public.stage_draws as draw where draw.stage_id = '$fixture_stage_id'),
  (select count(*)::text from public.stage_draw_audits as audit where audit.stage_id = '$fixture_stage_id'),
  (select count(*)::text from public.matches where tournament_id = '$fixture_tournament_id'),
  (select count(*)::text from public.stage_entries where tournament_id = '$fixture_tournament_id'),
  case when (select draw.is_current from public.stage_draws as draw where draw.stage_id = '$fixture_stage_id' and draw.is_current) then 't' else 'f' end
) from public.tournaments as tournament where tournament.id = '$fixture_tournament_id'") || fail 'cannot verify final state'
expected_state="$expected_next_revision|2|2|0|0|t"
[[ "$final_state" == "$expected_state" ]] || fail "unexpected final state: $final_state"

# Two ordinary generations of the same retained draw also serialize. The
# winner reuses version 2; the loser fails CAS without writing a third draw.
session_a_tag="draw_persist_A_$fixture_user_id"
session_b_tag="draw_persist_B_$fixture_user_id"
(
  run_psql >"$tmp_dir/generate-a.out" <<SQL
begin;
DO \$do\$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '$fixture_user_id', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"sub":"$fixture_user_id","role":"authenticated"}', true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('application_name', '$session_a_tag', true);
end
\$do\$;
set local role authenticated;
select (result ->> 'ok') || '|' || (result ->> 'revision')
from (select public.persist_tournament_schedule('$fixture_tournament_id', $expected_next_revision, ($payload_sql)) as result) as response;
select pg_catalog.pg_sleep(3);
commit;
SQL
) &
session_a_pid=$!
wait_for_redraw_lock
(
  run_psql >"$tmp_dir/generate-b.out" <<SQL
begin;
DO \$do\$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '$fixture_user_id', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"sub":"$fixture_user_id","role":"authenticated"}', true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('application_name', '$session_b_tag', true);
end
\$do\$;
set local role authenticated;
select (result ->> 'code') || '|' || coalesce(result ->> 'revision', '')
from (select public.persist_tournament_schedule('$fixture_tournament_id', $expected_next_revision, ($payload_sql)) as result) as response;
commit;
SQL
) &
session_b_pid=$!
wait_for_persist_waiter
wait "$session_a_pid" || fail 'first generation session failed'
session_a_pid=''
wait "$session_b_pid" || fail 'second generation session failed'
session_b_pid=''
generate_a_response=$(awk 'NF { last = $0 } END { print last }' "$tmp_dir/generate-a.out")
generate_b_response=$(awk 'NF { last = $0 } END { print last }' "$tmp_dir/generate-b.out")
[[ "$generate_a_response" == "true|$((expected_next_revision + 1))" ]] || fail "first generation did not commit once: $generate_a_response"
[[ "$generate_b_response" == 'stale_revision|' ]] || fail "second generation did not lose by CAS: $generate_b_response"
final_state=$(run_psql -Atc "select pg_catalog.concat_ws('|',
  tournament.schedule_revision::text,
  (select max(draw.version)::text from public.stage_draws as draw where draw.stage_id = '$fixture_stage_id'),
  (select count(*)::text from public.stage_draw_audits as audit where audit.stage_id = '$fixture_stage_id'),
  (select count(*)::text from public.matches where tournament_id = '$fixture_tournament_id'),
  (select count(*)::text from public.stage_entries where tournament_id = '$fixture_tournament_id')
) from public.tournaments as tournament where tournament.id = '$fixture_tournament_id'") || fail 'cannot verify generation state'
expected_state="$((expected_next_revision + 1))|2|2|2|4"
[[ "$final_state" == "$expected_state" ]] || fail "unexpected generation state: $final_state"
printf 'PASS: redraw/generation and generation/generation races serialized with one revision and no extra draw.\n'
