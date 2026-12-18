#!/usr/bin/env bash

set -u -o pipefail

readonly db_container_name='supabase_db_Sports_Tournament_Management'

docker_bin=''
db_container=''
tmp_dir=''
fixture_started='0'
fixture_user_id=''
fixture_email=''
fixture_tournament_id=''
fixture_division_id=''
fixture_group_stage_id=''
fixture_target_stage_id=''
team_ids=()
session_a_pid=''
session_b_pid=''

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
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
  for pid in "$session_a_pid" "$session_b_pid"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  if [[ -n "$db_container" && "$fixture_started" == '1' ]]; then
    run_psql >/dev/null 2>&1 <<SQL || final_status=1
begin;
delete from public.tournaments where id = '$fixture_tournament_id';
delete from auth.users where id = '$fixture_user_id' and email = '$fixture_email';
commit;
SQL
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

required_rpc=$(run_psql -Atc "select
  pg_catalog.to_regprocedure('public.apply_advancement_v1(uuid,uuid,bigint,jsonb,jsonb,jsonb)') is not null
  and pg_catalog.to_regprocedure('public.redraw_advancement_v1(uuid,uuid,bigint,text,jsonb,jsonb,jsonb)') is not null") \
  || fail 'cannot verify the local advancement RPCs'
[[ "$required_rpc" == 't' ]] || fail 'apply the advancement pairing migration locally first'

fixture_user_id="$(new_uuid)" || fail 'uuidgen or python3 is required'
fixture_email="$fixture_user_id@example.test"
fixture_tournament_id="$(new_uuid)" || fail 'uuidgen or python3 is required'
fixture_division_id="$(new_uuid)" || fail 'uuidgen or python3 is required'
fixture_group_stage_id="$(new_uuid)" || fail 'uuidgen or python3 is required'
fixture_target_stage_id="$(new_uuid)" || fail 'uuidgen or python3 is required'
for _ in {1..4}; do
  team_ids+=("$(new_uuid)") || fail 'uuidgen or python3 is required'
done
uuid_pattern='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
for fixture_id in "$fixture_user_id" "$fixture_tournament_id" "$fixture_division_id" \
  "$fixture_group_stage_id" "$fixture_target_stage_id" "${team_ids[@]}"; do
  [[ "$fixture_id" =~ $uuid_pattern ]] || fail 'generated invalid fixture UUID'
done

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/advancement-pairing.XXXXXX") \
  || fail 'cannot create a temporary output directory'
run_psql >/dev/null <<SQL || fail 'cannot create the grouped-source advancement fixture'
begin;
insert into auth.users (id, email) values ('$fixture_user_id', '$fixture_email');
insert into public.tournaments (id, owner_id, name, public_slug)
values ('$fixture_tournament_id', '$fixture_user_id', 'Advancement concurrency', '$fixture_tournament_id');
insert into public.divisions (id, tournament_id, name, division_order)
values ('$fixture_division_id', '$fixture_tournament_id', 'Main', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('$fixture_group_stage_id', '$fixture_tournament_id', '$fixture_division_id', 1, 'Groups', 'round_robin',
   '{"format":"round_robin","groupCount":2,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":4,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}'),
  ('$fixture_target_stage_id', '$fixture_tournament_id', '$fixture_division_id', 2, 'Final', 'single_elim',
   '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5},"pairingRule":"draw-v1"}');
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  ('${team_ids[0]}', '$fixture_tournament_id', '$fixture_division_id', 'A', 1),
  ('${team_ids[1]}', '$fixture_tournament_id', '$fixture_division_id', 'B', 2),
  ('${team_ids[2]}', '$fixture_tournament_id', '$fixture_division_id', 'C', 3),
  ('${team_ids[3]}', '$fixture_tournament_id', '$fixture_division_id', 'D', 4);
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage) values
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_group_stage_id', '${team_ids[0]}', 1, 1),
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_group_stage_id', '${team_ids[1]}', 1, 2),
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_group_stage_id', '${team_ids[2]}', 2, 3),
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_group_stage_id', '${team_ids[3]}', 2, 4);
insert into public.matches (
  tournament_id, division_id, stage_id, match_key, round_no, match_no
) values
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_target_stage_id', 'se:r1:m1', 1, 1),
  ('$fixture_tournament_id', '$fixture_division_id', '$fixture_target_stage_id', 'se:r1:m2', 1, 2);
commit;
SQL
fixture_started='1'

initial_revision=$(run_psql -Atc "select schedule_revision from public.tournaments where id = '$fixture_tournament_id'") \
  || fail 'cannot read the initial schedule revision'
[[ "$initial_revision" =~ ^[0-9]+$ ]] || fail 'initial schedule revision is invalid'

make_rpc_sql() {
  cat <<SQL
begin;
select pg_catalog.set_config('request.jwt.claim.sub', '$fixture_user_id', true) as jwt_sub \gset
select pg_catalog.set_config('request.jwt.claims', '{"sub":"$fixture_user_id","role":"authenticated"}', true) as jwt_claims \gset
select pg_catalog.set_config('private.schedule_revision_markers', '', true) as revision_marker \gset
set local role authenticated;
select case when response ->> 'ok' = 'true' then 'success'
            else response ->> 'code' end
from (select public.apply_advancement_v1(
  '$fixture_tournament_id', '$fixture_target_stage_id', $initial_revision,
  pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('team_id', '${team_ids[0]}', 'group_no', null, 'seed_in_stage', 1),
    pg_catalog.jsonb_build_object('team_id', '${team_ids[2]}', 'group_no', null, 'seed_in_stage', 2),
    pg_catalog.jsonb_build_object('team_id', '${team_ids[1]}', 'group_no', null, 'seed_in_stage', 3),
    pg_catalog.jsonb_build_object('team_id', '${team_ids[3]}', 'group_no', null, 'seed_in_stage', 4)
  ),
  pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'match_id', (select match.id from public.matches as match where match.stage_id = '$fixture_target_stage_id' and match.match_key = 'se:r1:m1'),
      'team_a_id', '${team_ids[0]}', 'team_b_id', '${team_ids[3]}'
    ),
    pg_catalog.jsonb_build_object(
      'match_id', (select match.id from public.matches as match where match.stage_id = '$fixture_target_stage_id' and match.match_key = 'se:r1:m2'),
      'team_a_id', '${team_ids[2]}', 'team_b_id', '${team_ids[1]}'
    )
  ),
  pg_catalog.jsonb_build_object(
    'version', 1,
    'kind', 'advancement',
    'method', 'draw-v1',
    'pairingRule', 'draw-v1',
    'byeRule', null,
    'sourceGroupCount', 2,
    'inputTeamIds', (select pg_catalog.jsonb_agg(team.id order by team.id)
      from public.teams as team where team.tournament_id = '$fixture_tournament_id'),
    'qualified', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('teamId', '${team_ids[0]}', 'group', 1, 'rank', 1),
      pg_catalog.jsonb_build_object('teamId', '${team_ids[1]}', 'group', 1, 'rank', 2),
      pg_catalog.jsonb_build_object('teamId', '${team_ids[2]}', 'group', 2, 'rank', 1),
      pg_catalog.jsonb_build_object('teamId', '${team_ids[3]}', 'group', 2, 'rank', 2)
    ),
    'fillers', '[]'::jsonb,
    'seeds', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('seed', 1, 'teamId', '${team_ids[0]}', 'group', 1, 'rank', 1, 'source', 'qualified'),
      pg_catalog.jsonb_build_object('seed', 2, 'teamId', '${team_ids[2]}', 'group', 2, 'rank', 1, 'source', 'qualified'),
      pg_catalog.jsonb_build_object('seed', 3, 'teamId', '${team_ids[1]}', 'group', 1, 'rank', 2, 'source', 'qualified'),
      pg_catalog.jsonb_build_object('seed', 4, 'teamId', '${team_ids[3]}', 'group', 2, 'rank', 2, 'source', 'qualified')
    ),
    'byeTeamIds', '[]'::jsonb,
    'firstRound', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('matchKey', 'se:r1:m1', 'teamAId', '${team_ids[0]}', 'teamBId', '${team_ids[3]}'),
      pg_catalog.jsonb_build_object('matchKey', 'se:r1:m2', 'teamAId', '${team_ids[2]}', 'teamBId', '${team_ids[1]}')
    )
  )
) as response) as result;
commit;
SQL
}

mkfifo "$tmp_dir/start-gate" || fail 'cannot create the concurrent start gate'
exec 9<>"$tmp_dir/start-gate"
run_rpc_after_gate() {
  local output_file=$1
  local error_file=$2
  local gate_signal=''
  IFS= read -r gate_signal <&9 || return 1
  [[ "$gate_signal" == 'start' ]] || return 1
  make_rpc_sql | run_psql >"$output_file" 2>"$error_file"
}
run_rpc_after_gate "$tmp_dir/session-a.out" "$tmp_dir/session-a.err" &
session_a_pid=$!
run_rpc_after_gate "$tmp_dir/session-b.out" "$tmp_dir/session-b.err" &
session_b_pid=$!
printf 'start\nstart\n' >&9
exec 9>&-
wait "$session_a_pid" || fail 'session A failed; inspect session-a.err in the temporary directory'
session_a_pid=''
wait "$session_b_pid" || fail 'session B failed; inspect session-b.err in the temporary directory'
session_b_pid=''

response_a=$(<"$tmp_dir/session-a.out")
response_b=$(<"$tmp_dir/session-b.out")
case "$response_a|$response_b" in
  'success|stale_revision'|'stale_revision|success') ;;
  *) fail "expected one success and one stale_revision, got '$response_a' and '$response_b'" ;;
esac

final_state=$(run_psql -Atc "select
  (select pg_catalog.count(*) = 1 from public.stage_draws where tournament_id = '$fixture_tournament_id' and stage_id = '$fixture_target_stage_id' and is_current)
  and (select pg_catalog.count(*) = 1 from public.stage_draw_audits where tournament_id = '$fixture_tournament_id' and stage_id = '$fixture_target_stage_id')
  and (select schedule_revision = $((initial_revision + 1)) from public.tournaments where id = '$fixture_tournament_id')") \
  || fail 'cannot verify the final advancement state'
[[ "$final_state" == 't' ]] || fail 'the race did not leave one current snapshot and one revision bump'

printf 'PASS: concurrent advancements returned %s / %s; one current snapshot and one revision bump remain.\n' "$response_a" "$response_b"
